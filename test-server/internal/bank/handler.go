package bank

import (
	"crypto/subtle"
	"log"
	"strconv"
	"strings"
	"time"

	"github.com/larsdecker/fints/test-server/internal/wire"
)

// request ist eine ausgepackte Kundennachricht.
type request struct {
	dialogID string
	msgNo    int
	login    string
	blz      string
	pin, tan string
	secFunc  string
	segs     []*wire.Segment // nur Auftragssegmente (HK...)
	hints    []string
}

func (q *request) find(typ string) *wire.Segment {
	for _, s := range q.segs {
		if s.Type == typ {
			return s
		}
	}
	return nil
}

// unpack prüft den Nachrichtenrahmen und holt die Aufträge heraus.
func unpack(raw []byte) (*request, string) {
	outer, err := wire.Parse(raw)
	if err != nil {
		return nil, err.Error()
	}
	q := &request{dialogID: "0", msgNo: 1}
	var inner []*wire.Segment
	for _, s := range outer {
		if s.Type == "HNVSD" {
			if inner, err = wire.Parse([]byte(s.Get(0, 0))); err != nil {
				return nil, "HNVSD: " + err.Error()
			}
		}
	}
	head, tail := outer[0], outer[len(outer)-1]
	if head.Type != "HNHBK" {
		return nil, "HNHBK fehlt"
	}
	q.dialogID = head.Get(2, 0)
	if q.msgNo, err = strconv.Atoi(head.Get(3, 0)); err != nil {
		return nil, "HNHBK: ungültige Nachrichtennummer"
	}
	if head.Get(1, 0) != "300" {
		return nil, "nur FinTS 3.0 (HBCI-Version 300) wird unterstützt"
	}
	if tail.Type != "HNHBS" {
		return nil, "HNHBS fehlt"
	}
	if inner == nil {
		return nil, "HNVSD fehlt, nur verschlüsselte Nachrichten nach PIN/TAN werden unterstützt"
	}
	if size, err := strconv.Atoi(head.Get(0, 0)); err != nil || size != len(raw) {
		q.hints = append(q.hints, "HNHBK nennt "+head.Get(0, 0)+" Bytes, empfangen wurden "+strconv.Itoa(len(raw)))
	}
	if tail.Get(0, 0) != head.Get(3, 0) {
		q.hints = append(q.hints, "Nachrichtennummern in HNHBK und HNHBS sind verschieden")
	}
	var sigHead, sigTail *wire.Segment
	for _, s := range inner {
		switch s.Type {
		case "HNSHK":
			sigHead = s
		case "HNSHA":
			sigTail = s
		default:
			q.segs = append(q.segs, s)
		}
	}
	if sigHead == nil || sigTail == nil {
		return nil, "Signatur (HNSHK/HNSHA) fehlt"
	}
	if sigHead.Get(2, 0) != sigTail.Get(0, 0) {
		q.hints = append(q.hints, "Sicherheitskontrollreferenz in HNSHK und HNSHA ist verschieden")
	}
	if len(q.segs) == 0 {
		return nil, "Nachricht enthält keinen Auftrag"
	}
	q.secFunc = sigHead.Get(1, 0)
	q.blz, q.login = sigHead.Get(10, 1), sigHead.Text(10, 2)
	q.pin, q.tan = sigTail.Text(2, 0), sigTail.Text(2, 1)
	return q, ""
}

// readable zeigt die Anfrage segmentweise, PIN und TAN geschwärzt.
func readable(raw []byte) string {
	outer, err := wire.Parse(raw)
	if err != nil {
		// Unlesbares wird nicht gezeigt, es könnte die PIN enthalten.
		return "(nicht lesbar: " + err.Error() + ")"
	}
	var b strings.Builder
	var dump func(segs []*wire.Segment)
	dump = func(segs []*wire.Segment) {
		for _, s := range segs {
			if s.Type == "HNVSD" {
				if in, err := wire.Parse([]byte(s.Get(0, 0))); err == nil {
					dump(in)
				}
				continue
			}
			o := wire.Out{Type: s.Type, Version: s.Version, Ref: s.Ref}
			for i, g := range s.Groups {
				elems := make([]string, len(g))
				for j, e := range g {
					elems[j] = wire.Escape(e)
					if s.Type == "HNSHA" && i == 2 && e != "" {
						elems[j] = "***"
					}
				}
				o.Groups = append(o.Groups, wire.G(elems...))
			}
			b.WriteString(printable(o.Encode(s.No)) + "\n")
		}
	}
	dump(outer)
	return b.String()
}

// Handle verarbeitet eine Kundennachricht (bereits von Base64 befreit).
// scenarioID stammt aus der URL; leer bedeutet: das aktive Szenario.
func (b *Bank) Handle(scenarioID string, raw []byte) Result {
	b.mu.Lock()
	defer b.mu.Unlock()
	if scenarioID == "" {
		scenarioID = b.active
	}
	entry := &LogEntry{Time: b.now(), Scenario: scenarioID, Request: readable(raw), Segments: []string{}, Codes: []string{}, Hints: []string{}}
	b.logSeq++
	entry.ID = b.logSeq
	b.log = append(b.log, entry)
	if len(b.log) > maxLogEntries {
		b.log = b.log[1:]
	}

	r := &reply{dialogID: "0", msgNo: 1, rets: map[int][]ret{}}
	var d *dialog
	finish := func(res Result) Result {
		if res.HTTPStatus == 0 && !res.Drop {
			res.Body, entry.Response = b.encode(r, d)
			entry.Codes = r.codes()
		} else if res.Drop {
			entry.Response = "(Verbindung getrennt)"
		} else {
			entry.Response = "(HTTP " + strconv.Itoa(res.HTTPStatus) + ")"
		}
		entry.Hints = append(entry.Hints, r.hints...)
		log.Printf("[%s] %s -> %s", scenarioID, strings.Join(entry.Segments, " "), strings.Join(append([]string{}, entry.Codes...), " "))
		for _, h := range entry.Hints {
			log.Printf("  Hinweis: %s", h)
		}
		return res
	}

	q, problem := unpack(raw)
	if q == nil {
		r.global = []ret{{"9110", "Unbekannter Aufbau: " + problem, nil}}
		return finish(Result{})
	}
	r.dialogID, r.msgNo, r.hints = q.dialogID, q.msgNo, q.hints
	entry.User, entry.Dialog = q.login, q.dialogID
	for _, s := range q.segs {
		entry.Segments = append(entry.Segments, s.Type)
	}
	d = b.dialogs[q.dialogID]
	scenario := b.cfg.scenario(scenarioID)
	if d != nil {
		scenario = d.scenario
		entry.Scenario = scenario.ID
	}

	res, fault := b.applyFaults(scenario, q)
	if res.HTTPStatus != 0 || res.Drop {
		return finish(res)
	}
	user := b.authenticate(q, r)
	if user == nil {
		delete(b.dialogs, q.dialogID)
		return finish(res)
	}
	// Auch eine Nachricht, die gleich mit einem Fehlercode beantwortet wird, verbraucht ihre Nummer.
	if d != nil && d.user == user && !b.acceptMessageNo(q, r, d) {
		return finish(res)
	}
	if fault != nil {
		r.global = []ret{{fault.Code, fault.Message, nil}}
		if fault.EndDialog {
			delete(b.dialogs, q.dialogID)
		}
		return finish(res)
	}
	if q.dialogID == "0" {
		d = b.openDialog(q, r, user, scenario)
	} else if d == nil || d.user != user {
		d = nil
		r.global = []ret{{"9800", "Abgebrochen", nil}, {"9120", "Nicht erwartet: Dialog-ID unbekannt oder Dialog bereits beendet", nil}}
	} else {
		b.continueDialog(q, r, d)
	}
	if d != nil {
		entry.Dialog = d.id
	}
	return finish(res)
}

// applyFaults verzögert oder stört die Nachricht. Liefert einen Fault mit Rückmeldecode, falls einer greift.
func (b *Bank) applyFaults(s *Scenario, q *request) (Result, *Fault) {
	var res Result
	var coded *Fault
	for i := range s.Faults {
		f := &s.Faults[i]
		if f.On != "*" && q.find(f.On) == nil {
			continue
		}
		key := s.ID + "/" + strconv.Itoa(i)
		b.faultHits[key]++
		n := b.faultHits[key] - f.Skip
		if n <= 0 || (f.Times > 0 && n > f.Times) {
			continue
		}
		res.Delay += time.Duration(f.DelayMs) * time.Millisecond
		if f.HTTPStatus != 0 {
			res.HTTPStatus = f.HTTPStatus
		}
		res.Drop = res.Drop || f.Drop
		if f.Code != "" && coded == nil {
			coded = f
		}
	}
	return res, coded
}

var scaMissing = []ret{{"9800", "Abgebrochen", nil}, {"9075", "Dialog abgebrochen - starke Authentifizierung erforderlich", nil}}

// scaTexts sind die Rückmeldungen, die eine Freigabe ankündigen.
var scaTexts = map[string]string{
	"0030": "Auftrag empfangen - Sicherheitsfreigabe erforderlich",
	"3955": "Sicherheitsfreigabe erfolgt über anderen Kanal",
	"3956": "Starke Kundenauthentifizierung noch ausstehend",
	"3957": "Auf Push Nachricht warten",
}

func equal(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

func (b *Bank) authenticate(q *request, r *reply) *User {
	abort := ret{"9800", "Abgebrochen", nil}
	ref := q.segs[0].No
	if q.blz != b.cfg.Bank.BLZ {
		r.hint("Die BLZ %s passt nicht zur Testbank (%s)", q.blz, b.cfg.Bank.BLZ)
	}
	for _, u := range b.cfg.Users {
		if u.Login != q.login {
			continue
		}
		if b.pinErrors[u.Login] >= maxPinAttempts {
			r.global = []ret{abort}
			r.add(ref, "9930", "Ihre PIN ist nach zu vielen Fehlversuchen gesperrt")
			return nil
		}
		if equal(q.pin, u.PIN) {
			b.pinErrors[u.Login] = 0
			return u
		}
		b.pinErrors[u.Login]++
	}
	r.global = []ret{abort}
	r.add(ref, "9942", "PIN ungültig")
	return nil
}

func (b *Bank) openDialog(q *request, r *reply, user *User, s *Scenario) *dialog {
	idn, vvb, syn, tan := q.find("HKIDN"), q.find("HKVVB"), q.find("HKSYN"), q.find("HKTAN")
	if idn == nil || vvb == nil {
		r.global = []ret{{"9800", "Abgebrochen", nil}, {"9120", "Nicht erwartet: Dialoginitialisierung (HKIDN und HKVVB) fehlt", nil}}
		return nil
	}
	if idn.Text(1, 0) != q.login {
		r.hint("Benutzerkennung in HKIDN und HNSHK ist verschieden")
	}
	d := &dialog{id: randomID(10), user: user, scenario: s, lastMsg: q.msgNo, systemID: idn.Text(2, 0), touchdowns: map[string]bool{}}
	b.dialogs[d.id] = d
	r.dialogID = d.id
	if q.msgNo != 1 {
		r.hint("Ein Dialog muss mit Nachricht 1 beginnen, empfangen wurde %d", q.msgNo)
	}
	if syn != nil && d.systemID == "0" {
		d.systemID = "SYS" + randomID(12)
	}
	if vvb.Get(0, 0) != strconv.Itoa(bpdVersion) || syn != nil {
		r.add(vvb.No, "3050", "BPD nicht mehr aktuell, aktuelle Version enthalten")
		r.data = append(r.data, b.bpd(d, vvb.No)...)
	}
	if vvb.Get(1, 0) != strconv.Itoa(updVersion) || syn != nil {
		r.add(vvb.No, "3050", "UPD nicht mehr aktuell, aktuelle Version enthalten")
		r.data = append(r.data, b.upd(d, vvb.No)...)
	}
	r.add(vvb.No, "3920", "Zugelassene Zwei-Schritt-Verfahren für den Benutzer", b.secFuncs(s)...)
	r.add(vvb.No, "0020", "Dialoginitialisierung erfolgreich")
	if syn != nil {
		r.data = append(r.data, wire.Out{Type: "HISYN", Version: 4, Ref: syn.No, Groups: []string{wire.T(d.systemID)}})
		r.add(syn.No, "0020", "Synchronisierung erfolgreich")
		return d // reiner Synchronisierungsdialog, Aufträge sind darin nicht erlaubt
	}
	switch {
	case s.needsTan("login") && tan != nil && tan.Text(1, 0) == "HKTAB":
		// Ohne TAN-Medium ist keine Freigabe möglich, daher ist dieser Dialog nur für HKTAB davon befreit (B.4.3.1.3).
		d.mediaOnly = true
		r.add(tan.No, "3076", "Keine starke Authentifizierung erforderlich")
		r.data = append(r.data, hitan(tan, "4", "noref", "nochallenge", nil))
	case !s.needsTan("login"):
		d.loggedIn = true
		if tan != nil {
			r.add(tan.No, "3076", "Keine starke Authentifizierung erforderlich")
			r.data = append(r.data, hitan(tan, "4", "noref", "nochallenge", nil))
		}
	case tan == nil:
		r.global = scaMissing
		delete(b.dialogs, d.id)
	default:
		d.login = b.newChallenge(d, b.pickMethod(q, r, s), "Login", "Bitte bestätigen Sie die Anmeldung im Online-Banking.", nil)
		b.announce(r, tan, d.login)
	}
	return d
}

func (b *Bank) secFuncs(s *Scenario) []string {
	var out []string
	for _, id := range s.TanMethods {
		out = append(out, b.cfg.method(id).SecurityFunction)
	}
	return out
}

// pickMethod wählt das TAN-Verfahren nach der Sicherheitsfunktion aus HNSHK.
func (b *Bank) pickMethod(q *request, r *reply, s *Scenario) *TanMethod {
	for _, id := range s.TanMethods {
		if m := b.cfg.method(id); m.SecurityFunction == q.secFunc {
			return m
		}
	}
	m := b.cfg.method(s.TanMethods[0])
	r.hint("Sicherheitsfunktion %s ist nicht zugelassen, verwendet wird %s", q.secFunc, m.SecurityFunction)
	return m
}

// acceptMessageNo prüft und verbraucht die Nachrichtennummer. Liefert false, wenn der Dialog deshalb abgebrochen wurde.
func (b *Bank) acceptMessageNo(q *request, r *reply, d *dialog) bool {
	if want := d.lastMsg + 1; q.msgNo != want {
		r.hint("Nachrichtennummer %d empfangen, erwartet war %d. Laut Spezifikation lehnt die Bank das ab", q.msgNo, want)
		if d.scenario.StrictMessageNumbers {
			r.global = []ret{{"9800", "Abgebrochen", nil}, {"9120", "Nicht erwartet: Nachrichtennummer falsch", nil}}
			delete(b.dialogs, d.id)
			return false
		}
	}
	d.lastMsg = q.msgNo
	return true
}

func (b *Bank) continueDialog(q *request, r *reply, d *dialog) {
	if end := q.find("HKEND"); end != nil {
		r.add(end.No, "0100", "Dialog beendet")
		delete(b.dialogs, d.id)
		return
	}
	tan := q.find("HKTAN")
	if tan != nil && (tan.Get(0, 0) == "2" || tan.Get(0, 0) == "S") {
		b.confirm(q, r, d, tan)
		return
	}
	if d.loggedIn && b.handleVop(q, r, d, tan) {
		return
	}
	for _, seg := range q.segs {
		if seg.Type == "HKTAN" {
			continue
		}
		if !d.loggedIn && !(d.mediaOnly && seg.Type == "HKTAB") {
			r.add(seg.No, "9120", "Nicht erwartet: Der Login ist noch nicht freigegeben")
			continue
		}
		b.submit(q, r, d, seg, tan)
	}
}

// submit nimmt einen Auftrag an und führt ihn aus oder fordert eine Freigabe.
func (b *Bank) submit(q *request, r *reply, d *dialog, seg, tan *wire.Segment) {
	op, ok := operations[seg.Type]
	if !ok || isVop(seg.Type) || !d.scenario.offers(seg.Type) {
		r.add(seg.No, "9010", "Verarbeitung nicht möglich: Geschäftsvorfall "+seg.Type+" wird nicht unterstützt")
		return
	}
	if !containsInt(d.scenario.versions(seg.Type), seg.Version) {
		r.add(seg.No, "9010", "Verarbeitung nicht möglich: Segmentversion "+strconv.Itoa(seg.Version)+" von "+seg.Type+" wird nicht unterstützt")
		return
	}
	if seg.Type == "HKCCS" || seg.Type == "HKDSE" {
		if _, latin1 := wire.XMLToUTF8(seg.Get(2, 0)); latin1 {
			r.hint("Die pain message in %s ist kein gültiges UTF-8. Umlaute kommen bei echten Banken vermutlich falsch an", seg.Type)
		}
	}
	text, bad := op.check(b, d, seg)
	if bad != nil {
		r.add(seg.No, bad.code, bad.text)
		return
	}
	if !d.scenario.needsTan(seg.Type) || (op.exempt != nil && op.exempt(b, d, seg)) {
		if tan != nil {
			r.add(tan.No, "3076", "Keine starke Authentifizierung erforderlich")
			r.data = append(r.data, hitan(tan, "4", "noref", "nochallenge", nil))
		}
		op.run(b, r, d, seg, seg.No)
		return
	}
	if tan == nil {
		r.global = scaMissing
		delete(b.dialogs, d.id)
		return
	}
	if tan.Text(1, 0) != seg.Type {
		r.hint("HKTAN verweist auf %q, freizugeben ist %s", tan.Text(1, 0), seg.Type)
	}
	if d.scenario.HirmsPerSegment {
		r.add(seg.No, "0010", "Auftrag entgegengenommen")
	}
	b.announce(r, tan, b.newChallenge(d, b.pickMethod(q, r, d.scenario), op.title, text, seg))
}

// announce meldet dem Client, dass eine Freigabe nötig ist.
func (b *Bank) announce(r *reply, tan *wire.Segment, c *Challenge) {
	codes := []string{"0030"}
	if c.Kind == KindPush {
		if codes = c.push.Codes; len(codes) == 0 {
			codes = []string{"3955"}
		}
	}
	for _, code := range codes {
		r.add(tan.No, code, scaTexts[code])
	}
	r.data = append(r.data, hitan(tan, "4", c.ID, c.Text, c))
}

// confirm bearbeitet HKTAN-Prozess 2 (TAN eingegeben) und S (Statusabfrage).
func (b *Bank) confirm(q *request, r *reply, d *dialog, tan *wire.Segment) {
	process, id := tan.Get(0, 0), tan.Text(4, 0)
	var c *Challenge
	for _, x := range b.challenges {
		if x.ID == id && x.dialogID == d.id {
			c = x
		}
	}
	if c == nil || c.Status == StatusDone {
		r.add(tan.No, "9210", "Auftragsreferenz unbekannt oder bereits erledigt")
		return
	}
	if (process == "S") != (c.Kind == KindPush) {
		r.add(tan.No, "9210", "TAN-Prozess "+process+" passt nicht zum Verfahren "+c.Method)
		return
	}
	if vpa := q.find("HKVPA"); c.vopID != "" && vpa != nil {
		if vpa.Get(0, 0) != c.vopID {
			r.add(vpa.No, "9010", "VOP-ID unbekannt")
			return
		}
		c.vopID = ""
	}
	if c.vopID != "" {
		r.add(tan.No, "9210", "Auftrag kann so nicht ausgeführt werden: HKVPA fehlt")
		return
	}
	b.refresh(c)
	fail := func(code, text string) {
		r.add(tan.No, code, text)
		if c == d.login {
			r.global = []ret{{"9800", "Abgebrochen", nil}}
			delete(b.dialogs, d.id)
		}
	}
	switch c.Status {
	case StatusExpired:
		fail("9951", "Zeitüberschreitung im Zwei-Schritt-Verfahren - TAN ungültig")
		return
	case StatusRejected:
		fail("9210", "Auftrag abgelehnt - Freigabe in der App verweigert")
		return
	}
	if process == "S" {
		now := b.now()
		wait, since := c.method.FirstPollSecond, c.CreatedAt
		if c.Polls > 0 {
			wait, since = c.method.NextPollSecond, c.lastPoll
		}
		// 100 ms Toleranz für Uhren und Laufzeiten.
		if now.Sub(since) < time.Duration(wait)*time.Second-100*time.Millisecond {
			r.hint("Statusabfrage zu früh: laut HITANS sind %d s Wartezeit nötig", wait)
		}
		c.Polls++
		c.lastPoll = now
		if c.method.MaxPolls > 0 && c.Polls > c.method.MaxPolls {
			c.Status = StatusExpired
			fail("9951", "Maximale Anzahl Statusabfragen überschritten")
			return
		}
		if c.Status == StatusPending {
			r.add(tan.No, "3956", "Starke Kundenauthentifizierung noch ausstehend")
			r.data = append(r.data, hitan(tan, "S", c.ID, "nochallenge", nil))
			return
		}
	} else if !equal(q.tan, d.user.TAN) {
		c.failures++
		if c.failures >= maxTanAttempts {
			c.Status = StatusRejected
			fail("9941", "TAN ungültig, der Auftrag wurde nach zu vielen Fehlversuchen verworfen")
			return
		}
		r.add(tan.No, "9941", "TAN ungültig")
		return
	}
	c.Status = StatusDone
	r.add(tan.No, "0020", "Auftrag ausgeführt")
	r.data = append(r.data, hitan(tan, process, c.ID, "nochallenge", nil))
	if c == d.login {
		d.loggedIn = true
		return
	}
	operations[c.order.Type].run(b, r, d, c.order, tan.No)
}

func containsInt(list []int, v int) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

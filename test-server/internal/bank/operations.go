package bank

import (
	"encoding/xml"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/larsdecker/fints/test-server/internal/wire"
)

// operation ist ein Geschäftsvorfall.
type operation struct {
	title     string
	versions  []int // standardmäßig angeboten
	supported []int // im Szenario wählbar
	params    string
	depot     bool
	// check prüft den Auftrag vor einer Freigabe und liefert den Text für den Kunden.
	check func(*Bank, *dialog, *wire.Segment) (string, *ret)
	// exempt nimmt einen Auftrag von der Freigabe aus.
	exempt func(*Bank, *dialog, *wire.Segment) bool
	// run führt den Auftrag aus; ref ist das Segment, auf das sich die Antwort bezieht.
	run func(b *Bank, r *reply, d *dialog, seg *wire.Segment, ref int)
}

var operations map[string]operation

func init() {
	operations = map[string]operation{
		"HKSPA": {title: "Kontoübersicht", versions: []int{1}, supported: []int{1},
			params: "J:N:N:" + wire.T(pain001) + ":" + wire.T(pain008), check: checkNothing, run: runAccounts},
		"HKSAL": {title: "Saldenabfrage", versions: []int{5, 6}, supported: []int{5, 6, 7}, check: checkAccount, run: runBalance},
		"HKKAZ": {title: "Umsatzabfrage", versions: []int{6, 7}, supported: []int{5, 6, 7}, params: strconv.Itoa(historyDays) + ":N:N",
			check: checkStatements, exempt: recentStatements, run: runMT940},
		"HKCAZ": {title: "Umsatzabfrage", versions: []int{1}, supported: []int{1}, params: strconv.Itoa(historyDays) + ":N:N:" + wire.T(camt052),
			check: checkStatements, exempt: recentStatements, run: runCamt},
		"HKCDB": {title: "Daueraufträge", versions: []int{1}, supported: []int{1}, params: "", check: checkAccount, run: runStandingOrders},
		"HKWPD": {title: "Depotaufstellung", versions: []int{6}, supported: []int{5, 6}, params: "N:N:N", depot: true, check: checkDepot, run: runHoldings},
		"HKCCS": {title: "Überweisung", versions: []int{1}, supported: []int{1}, check: checkTransfer, run: runTransfer},
		"HKDSE": {title: "Lastschrift", versions: []int{1}, supported: []int{1}, params: "2:30:2:30", check: checkDebit, run: runDebit},
		"HKTAB": {title: "TAN-Medien", versions: []int{4, 5}, supported: []int{4, 5}, check: checkNothing, run: runTanMedia},
		// Beide werden in vop.go bearbeitet, nicht als eigenständiger Auftrag.
		"HKVPP": {title: "Namensabgleich", versions: []int{1}, supported: []int{1}, params: vopParams},
		"HKVPA": {title: "Ausführung nach Namensabgleich", versions: []int{1}, supported: []int{1}},
	}
}

// --- Konten ------------------------------------------------------------------

type booking struct {
	date                     time.Time
	cents                    int64
	name, iban, bic, purpose string
	endToEnd                 string
}

// ledger ist der laufende Stand eines Kontos.
type ledger struct {
	*Account
	balance  int64
	bookings []booking // älteste zuerst
}

func (l *ledger) isDepot() bool { return l.Type >= 30 && l.Type < 40 }

func cents(v float64) int64 { return int64(math.Round(v * 100)) }

// amount formatiert Cent im FinTS-Format wert ("12,5", "0,").
func amount(c int64) string {
	if c < 0 {
		c = -c
	}
	return strings.TrimRight(fmt.Sprintf("%d,%02d", c/100, c%100), "0")
}

func display(c int64, currency string) string {
	return fmt.Sprintf("%d,%02d %s", c/100, c%100, currency)
}

func day(t time.Time) time.Time {
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
}

func newLedger(a *Account, now time.Time) *ledger {
	l := &ledger{Account: a, balance: cents(a.Balance)}
	for _, t := range a.Transactions {
		l.bookings = append(l.bookings, booking{day(now).AddDate(0, 0, -t.DaysAgo), cents(t.Amount), t.Name, t.IBAN, t.BIC, t.Purpose, t.EndToEnd})
	}
	sort.SliceStable(l.bookings, func(i, j int) bool { return l.bookings[i].date.Before(l.bookings[j].date) })
	return l
}

func (l *ledger) book(k booking) {
	l.balance += k.cents
	l.bookings = append(l.bookings, k)
}

// ledgerFor findet das Konto der ersten Elementgruppe über IBAN oder Kontonummer.
func (b *Bank) ledgerFor(d *dialog, seg *wire.Segment) *ledger {
	if len(seg.Groups) == 0 {
		return nil
	}
	for _, l := range b.accounts[d.user.Login] {
		for _, e := range seg.Groups[0] {
			if e != "" && (e == l.IBAN || e == l.Number) {
				return l
			}
		}
	}
	return nil
}

var badAccount = &ret{"9210", "Keine gültige Kontoverbindung des Kunden", nil}

func checkNothing(*Bank, *dialog, *wire.Segment) (string, *ret) { return "", nil }

func checkAccount(b *Bank, d *dialog, seg *wire.Segment) (string, *ret) {
	l := b.ledgerFor(d, seg)
	if l == nil {
		return "", badAccount
	}
	return operations[seg.Type].title + " für " + l.IBAN, nil
}

func checkDepot(b *Bank, d *dialog, seg *wire.Segment) (string, *ret) {
	if l := b.ledgerFor(d, seg); l != nil && !l.isDepot() {
		return "", &ret{"9210", "Konto ist kein Depotkonto", nil}
	}
	return checkAccount(b, d, seg)
}

func done(r *reply, ref int) { r.add(ref, "0020", "Auftrag ausgeführt") }

func runAccounts(b *Bank, r *reply, d *dialog, _ *wire.Segment, ref int) {
	o := wire.Out{Type: "HISPA", Version: 1, Ref: ref}
	for _, l := range b.accounts[d.user.Login] {
		o.Groups = append(o.Groups, "J:"+b.kti(l))
	}
	r.data = append(r.data, o)
	done(r, ref)
}

// runTanMedia meldet das Gerät des Kunden für jedes TAN-Verfahren des Szenarios.
func runTanMedia(b *Bank, r *reply, d *dialog, seg *wire.Segment, ref int) {
	o := wire.Out{Type: "HITAB", Version: seg.Version, Ref: ref, Groups: []string{"0"}}
	for _, id := range d.scenario.TanMethods {
		m := b.cfg.method(id)
		class, secFunc, phone := "M", "", "*******89"
		if m.Kind == KindPush && seg.Version >= 5 {
			class, secFunc, phone = "B", m.SecurityFunction, ""
		}
		elems := []string{class, "1"}
		if seg.Version >= 5 {
			elems = append(elems, secFunc)
		}
		// Karte (3), Konto (4), gültig ab/bis, Listennummer
		elems = append(elems, make([]string, 10)...)
		elems = append(elems, wire.T(d.user.Device), wire.T(phone))
		o.Groups = append(o.Groups, wire.G(elems...))
	}
	r.data = append(r.data, o)
	done(r, ref)
}

func runBalance(b *Bank, r *reply, d *dialog, seg *wire.Segment, ref int) {
	l := b.ledgerFor(d, seg)
	acct := b.ktv(l)
	if seg.Version >= 7 {
		acct = b.kti(l)
	}
	sign := "C"
	if l.balance < 0 {
		sign = "D"
	}
	limit := cents(l.CreditLimit)
	available := l.balance + limit
	if available < 0 {
		available = 0
	}
	date := b.now().Format("20060102")
	r.data = append(r.data, wire.Out{Type: "HISAL", Version: seg.Version, Ref: ref, Groups: []string{
		acct, wire.T(l.Product), l.Currency, wire.G(sign, amount(l.balance), l.Currency, date), wire.G("C", "0,", l.Currency, date),
		wire.G(amount(limit), l.Currency), wire.G(amount(available), l.Currency)}})
	done(r, ref)
}

// --- Umsätze -----------------------------------------------------------------

// period liest den Zeitraum. Bei HKCAZ steht davor noch das CAMT-Format.
func (b *Bank) period(seg *wire.Segment) (from, to time.Time, problem *ret) {
	first := 2
	if seg.Type == "HKCAZ" {
		first = 3
	}
	today := day(b.now())
	from, to = today.AddDate(0, 0, -historyDays), today
	var err error
	if v := seg.Get(first, 0); v != "" {
		if from, err = time.Parse("20060102", v); err != nil {
			return from, to, &ret{"9130", "Inhalt syntaktisch ungültig: Von-Datum", nil}
		}
	}
	if v := seg.Get(first+1, 0); v != "" {
		if to, err = time.Parse("20060102", v); err != nil {
			return from, to, &ret{"9130", "Inhalt syntaktisch ungültig: Bis-Datum", nil}
		}
	}
	if to.Before(from) {
		return from, to, &ret{"9210", "Bereichende darf nicht vor Bereichanfang liegen", nil}
	}
	return from, to, nil
}

func checkStatements(b *Bank, d *dialog, seg *wire.Segment) (string, *ret) {
	if _, _, bad := b.period(seg); bad != nil {
		return "", bad
	}
	return checkAccount(b, d, seg)
}

func recentStatements(b *Bank, d *dialog, seg *wire.Segment) bool {
	from, _, _ := b.period(seg)
	return d.scenario.FreeDays > 0 && !from.Before(day(b.now()).AddDate(0, 0, -d.scenario.FreeDays))
}

// page ist ein Ausschnitt der Umsätze mit passenden Salden.
type page struct {
	number           int
	opening, closing int64
	from, to         time.Time
	bookings         []booking
}

// statementPage wählt die Seite zum Aufsetzpunkt und meldet 3040, wenn weitere folgen.
func (b *Bank) statementPage(r *reply, d *dialog, l *ledger, seg *wire.Segment, ref, touchdownAt int) *page {
	from, to, _ := b.period(seg)
	p := &page{number: 1, from: from, to: to}
	opening := l.balance
	for _, k := range l.bookings {
		if !k.date.Before(from) {
			opening -= k.cents
		}
	}
	var all []booking
	for _, k := range l.bookings {
		if !k.date.Before(from) && !k.date.After(to) {
			all = append(all, k)
		}
	}
	start, size := 0, d.scenario.PageSize
	if t := seg.Get(touchdownAt, 0); t != "" {
		n, err := strconv.Atoi(strings.TrimPrefix(t, "SEITE-"))
		if err != nil || size == 0 || n < 2 || (n-1)*size >= len(all) {
			r.add(ref, "9210", "Aufsetzpunkt ungültig")
			return nil
		}
		p.number, start = n, (n-1)*size
	} else if d.touchdowns[seg.Type] {
		r.hint("%s ohne den gemeldeten Aufsetzpunkt wiederholt, die erste Seite wird erneut geliefert", seg.Type)
	}
	delete(d.touchdowns, seg.Type)
	if len(all) == 0 {
		r.add(ref, "3010", "Es liegen keine Einträge vor")
		return nil
	}
	for _, k := range all[:start] {
		opening += k.cents
	}
	end := len(all)
	if size > 0 && start+size < end {
		end = start + size
		d.touchdowns[seg.Type] = true
		r.add(ref, "3040", "Auftrag nur teilweise ausgeführt", "SEITE-"+strconv.Itoa(p.number+1))
	}
	p.bookings = all[start:end]
	p.opening, p.closing = opening, opening
	for _, k := range p.bookings {
		p.closing += k.cents
	}
	done(r, ref)
	return p
}

func runMT940(b *Bank, r *reply, d *dialog, seg *wire.Segment, ref int) {
	l := b.ledgerFor(d, seg)
	if p := b.statementPage(r, d, l, seg, ref, 5); p != nil {
		r.data = append(r.data, wire.Out{Type: "HIKAZ", Version: seg.Version, Ref: ref, Groups: []string{wire.B([]byte(wire.ToLatin1(mt940(b.cfg.Bank.BLZ, l, p))))}})
	}
}

func runCamt(b *Bank, r *reply, d *dialog, seg *wire.Segment, ref int) {
	l := b.ledgerFor(d, seg)
	if p := b.statementPage(r, d, l, seg, ref, 6); p != nil {
		r.data = append(r.data, wire.Out{Type: "HICAZ", Version: seg.Version, Ref: ref, Groups: []string{
			b.kti(l), wire.T(camt052), wire.B([]byte(camt(l, p, b.now())))}})
	}
}

func signOf(c int64) string {
	if c < 0 {
		return "D"
	}
	return "C"
}

// chunks teilt einen Text in SWIFT-Felder zu höchstens 27 Zeichen.
func chunks(s string) []string {
	r := []rune(s)
	var out []string
	for len(r) > 27 {
		out = append(out, string(r[:27]))
		r = r[27:]
	}
	return append(out, string(r))
}

func mt940(blz string, l *ledger, p *page) string {
	var b strings.Builder
	line := func(f string, a ...any) { fmt.Fprintf(&b, f+"\r\n", a...) }
	// Führende Nullen und zwei Nachkommastellen sind im SWIFT-Format üblich.
	swift := func(c int64) string {
		if c < 0 {
			c = -c
		}
		return fmt.Sprintf("%d,%02d", c/100, c%100)
	}
	b.WriteString("\r\n")
	line(":20:STARTUMS")
	line(":25:%s/%s", blz, l.Number)
	line(":28C:0/%d", p.number)
	line(":60F:%s%s%s%s", signOf(p.opening), p.from.Format("060102"), l.Currency, swift(p.opening))
	for _, k := range p.bookings {
		code, gvc := "Gutschrift", "166"
		if k.cents < 0 {
			code, gvc = "Überweisung", "177"
		}
		line(":61:%s%s%s%sN%sNONREF", k.date.Format("060102"), k.date.Format("0102"), signOf(k.cents), swift(k.cents), "TRF")
		fields := append(chunks("EREF+"+k.endToEnd), chunks("SVWZ+"+k.purpose)...)
		text := gvc + "?00" + code + "?109310"
		for i, f := range fields {
			if i >= 10 {
				break
			}
			text += fmt.Sprintf("?%d%s", 20+i, f)
		}
		name := chunks(k.name)
		text += "?30" + k.bic + "?31" + k.iban + "?32" + name[0]
		if len(name) > 1 {
			text += "?33" + name[1]
		}
		line(":86:%s", text)
	}
	line(":62F:%s%s%s%s", signOf(p.closing), p.to.Format("060102"), l.Currency, swift(p.closing))
	line("-")
	return b.String()
}

func xmlText(s string) string {
	var b strings.Builder
	_ = xml.EscapeText(&b, []byte(s)) // strings.Builder liefert keine Fehler
	return b.String()
}

func decimal(c int64) string {
	if c < 0 {
		c = -c
	}
	return fmt.Sprintf("%d.%02d", c/100, c%100)
}

func camt(l *ledger, p *page, now time.Time) string {
	ind := func(c int64) string {
		if c < 0 {
			return "DBIT"
		}
		return "CRDT"
	}
	var b strings.Builder
	w := func(f string, a ...any) { fmt.Fprintf(&b, f, a...) }
	stamp := now.Format("2006-01-02T15:04:05")
	w(`<?xml version="1.0" encoding="UTF-8"?><Document xmlns="%s"><BkToCstmrAcctRpt><GrpHdr><MsgId>TEST-%d</MsgId><CreDtTm>%s</CreDtTm></GrpHdr>`, camt052, now.UnixNano(), stamp)
	w(`<Rpt><Id>TEST</Id><CreDtTm>%s</CreDtTm><Acct><Id><IBAN>%s</IBAN></Id><Ccy>%s</Ccy></Acct>`, stamp, l.IBAN, l.Currency)
	bal := func(code string, c int64, t time.Time) {
		w(`<Bal><Tp><CdOrPrtry><Cd>%s</Cd></CdOrPrtry></Tp><Amt Ccy="%s">%s</Amt><CdtDbtInd>%s</CdtDbtInd><Dt><Dt>%s</Dt></Dt></Bal>`, code, l.Currency, decimal(c), ind(c), t.Format("2006-01-02"))
	}
	bal("PRCD", p.opening, p.from)
	bal("CLBD", p.closing, p.to)
	for i, k := range p.bookings {
		date := k.date.Format("2006-01-02")
		party, agent := "Dbtr", "DbtrAgt"
		if k.cents < 0 {
			party, agent = "Cdtr", "CdtrAgt"
		}
		w(`<Ntry><Amt Ccy="%s">%s</Amt><CdtDbtInd>%s</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>%s</Dt></BookgDt><ValDt><Dt>%s</Dt></ValDt><AcctSvcrRef>%s-%d-%d</AcctSvcrRef>`,
			l.Currency, decimal(k.cents), ind(k.cents), date, date, k.date.Format("20060102"), p.number, i)
		w(`<NtryDtls><TxDtls><Refs><EndToEndId>%s</EndToEndId></Refs><RltdPties><%s><Pty><Nm>%s</Nm></Pty></%s><%sAcct><Id><IBAN>%s</IBAN></Id></%sAcct></RltdPties>`,
			xmlText(k.endToEnd), party, xmlText(k.name), party, party, xmlText(k.iban), party)
		w(`<RltdAgts><%s><FinInstnId><BICFI>%s</BICFI></FinInstnId></%s></RltdAgts><RmtInf><Ustrd>%s</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`,
			agent, xmlText(k.bic), agent, xmlText(k.purpose))
	}
	w(`</Rpt></BkToCstmrAcctRpt></Document>`)
	return b.String()
}

// --- Daueraufträge und Depot ---------------------------------------------------

func runStandingOrders(b *Bank, r *reply, d *dialog, seg *wire.Segment, ref int) {
	l := b.ledgerFor(d, seg)
	if len(l.StandingOrders) == 0 {
		r.add(ref, "3010", "Es liegen keine Einträge vor")
		return
	}
	now := b.now()
	for i, s := range l.StandingOrders {
		next := time.Date(now.Year(), now.Month(), s.Day, 0, 0, 0, 0, time.UTC)
		if !next.After(day(now)) {
			next = next.AddDate(0, 1, 0)
		}
		sum := decimal(cents(s.Amount))
		pain := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?><Document xmlns="%s"><CstmrCdtTrfInitn><GrpHdr><MsgId>DA-%d</MsgId><CreDtTm>%s</CreDtTm><NbOfTxs>1</NbOfTxs><CtrlSum>%s</CtrlSum><InitgPty><Nm>%s</Nm></InitgPty></GrpHdr>`+
			`<PmtInf><PmtInfId>DA-%d</PmtInfId><PmtMtd>TRF</PmtMtd><ReqdExctnDt>1999-01-01</ReqdExctnDt><Dbtr><Nm>%s</Nm></Dbtr><DbtrAcct><Id><IBAN>%s</IBAN></Id></DbtrAcct><DbtrAgt><FinInstnId><BIC>%s</BIC></FinInstnId></DbtrAgt>`+
			`<CdtTrfTxInf><PmtId><EndToEndId>NOTPROVIDED</EndToEndId></PmtId><Amt><InstdAmt Ccy="%s">%s</InstdAmt></Amt><CdtrAgt><FinInstnId><BIC>%s</BIC></FinInstnId></CdtrAgt><Cdtr><Nm>%s</Nm></Cdtr><CdtrAcct><Id><IBAN>%s</IBAN></Id></CdtrAcct><RmtInf><Ustrd>%s</Ustrd></RmtInf></CdtTrfTxInf></PmtInf></CstmrCdtTrfInitn></Document>`,
			pain001, i+1, now.AddDate(-1, 0, 0).Format("2006-01-02T15:04:05"), sum, xmlText(d.user.Name), i+1, xmlText(d.user.Name), l.IBAN, l.BIC,
			l.Currency, sum, xmlText(s.BIC), xmlText(s.Name), xmlText(s.IBAN), xmlText(s.Purpose))
		r.data = append(r.data, wire.Out{Type: "HICDB", Version: 1, Ref: ref, Groups: []string{
			b.kti(l), wire.T(pain001), wire.B([]byte(pain)), "DA-" + strconv.Itoa(i+1),
			wire.G(next.Format("20060102"), "M", strconv.Itoa(s.Interval), strconv.Itoa(s.Day))}})
	}
	done(r, ref)
}

func runHoldings(b *Bank, r *reply, d *dialog, seg *wire.Segment, ref int) {
	l := b.ledgerFor(d, seg)
	if len(l.Holdings) == 0 {
		r.add(ref, "3010", "Es liegen keine Einträge vor")
		return
	}
	date := b.now().Format("20060102")
	num := func(v float64) string {
		s := strings.Replace(strconv.FormatFloat(v, 'f', -1, 64), ".", ",", 1)
		if !strings.Contains(s, ",") {
			s += ","
		}
		return s
	}
	lines := []string{"", ":16R:GENL", ":28E:1/ONLY", ":20C::SEME//NONREF", ":23G:NEWM", ":98A::PREP//" + date, ":22F::STTY//CUST",
		":97A::SAFE//" + b.cfg.Bank.BLZ + "/" + l.Number, ":17B::ACTI//Y", ":16S:GENL"}
	for _, h := range l.Holdings {
		lines = append(lines, ":16R:FIN", ":35B:ISIN "+h.ISIN, "/DE/"+h.ISIN[5:11], h.Name, ":90B::MRKT//ACTU/"+l.Currency+num(h.Price),
			":98A::PRIC//"+date, ":93B::AGGR//UNIT/"+num(h.Pieces), ":19A::HOLD//"+l.Currency+num(float64(cents(h.Pieces*h.Price))/100),
			":70E::HOLD//1STK", "2"+num(h.BuyPrice)+"+"+l.Currency, ":16S:FIN")
	}
	lines = append(lines, "-")
	r.data = append(r.data, wire.Out{Type: "HIWPD", Version: seg.Version, Ref: ref, Groups: []string{wire.B([]byte(wire.ToLatin1(strings.Join(lines, "\r\n"))))}})
	done(r, ref)
}

// --- Zahlungen -----------------------------------------------------------------

type painParty struct {
	Name string `xml:"Nm"`
}
type painAccount struct {
	IBAN string `xml:"Id>IBAN"`
}
type painAmount struct {
	Currency string `xml:"Ccy,attr"`
	Value    string `xml:",chardata"`
}

// painDoc liest die benötigten Felder aus pain.001 und pain.008.
type painDoc struct {
	Transfers []struct {
		Date    string      `xml:"ReqdExctnDt"`
		Account painAccount `xml:"DbtrAcct"`
		Txs     []struct {
			EndToEnd string      `xml:"PmtId>EndToEndId"`
			Amount   painAmount  `xml:"Amt>InstdAmt"`
			BIC      string      `xml:"CdtrAgt>FinInstnId>BIC"`
			Party    painParty   `xml:"Cdtr"`
			Account  painAccount `xml:"CdtrAcct"`
			Purpose  []string    `xml:"RmtInf>Ustrd"`
		} `xml:"CdtTrfTxInf"`
	} `xml:"CstmrCdtTrfInitn>PmtInf"`
	Debits []struct {
		Account painAccount `xml:"CdtrAcct"`
		Txs     []struct {
			Amount  painAmount  `xml:"InstdAmt"`
			Party   painParty   `xml:"Dbtr"`
			Account painAccount `xml:"DbtrAcct"`
		} `xml:"DrctDbtTxInf"`
	} `xml:"CstmrDrctDbtInitn>PmtInf"`
}

func parsePain(seg *wire.Segment) (*painDoc, *ret) {
	text, _ := wire.XMLToUTF8(seg.Get(2, 0))
	var doc painDoc
	if err := xml.Unmarshal([]byte(text), &doc); err != nil {
		return nil, &ret{"9130", "Inhalt syntaktisch ungültig: SEPA pain message ist kein gültiges XML", nil}
	}
	return &doc, nil
}

// parseCents liest einen XML-Betrag wie "10.5" ohne Rundungsfehler.
func parseCents(s string) (int64, bool) {
	whole, frac, _ := strings.Cut(strings.TrimSpace(s), ".")
	if len(frac) > 2 || len(whole) > 12 {
		return 0, false
	}
	n, err := strconv.ParseUint(whole+(frac + "00")[:2], 10, 63)
	return int64(n), err == nil && whole != ""
}

func validIBAN(s string) bool {
	if len(s) < 15 || len(s) > 34 {
		return false
	}
	rem := 0
	for _, c := range s[4:] + s[:4] {
		switch {
		case c >= '0' && c <= '9':
			rem = (rem*10 + int(c-'0')) % 97
		case c >= 'A' && c <= 'Z':
			rem = (rem*100 + int(c-'A') + 10) % 97
		default:
			return false
		}
	}
	return rem == 1
}

// transferOf liest die eine erlaubte Überweisung eines HKCCS.
func transferOf(b *Bank, d *dialog, seg *wire.Segment) (*booking, *ret) {
	l := b.ledgerFor(d, seg)
	if l == nil {
		return nil, badAccount
	}
	doc, bad := parsePain(seg)
	if bad != nil {
		return nil, bad
	}
	if len(doc.Transfers) != 1 || len(doc.Transfers[0].Txs) != 1 {
		return nil, &ret{"9170", "Tritt zu oft auf oder fehlt: HKCCS braucht genau eine Überweisung", nil}
	}
	pay := doc.Transfers[0]
	tx := pay.Txs[0]
	c, ok := parseCents(tx.Amount.Value)
	switch {
	case pay.Account.IBAN != l.IBAN:
		return nil, &ret{"9210", "Keine Berechtigung für dieses Konto", nil}
	case !ok || c == 0:
		return nil, &ret{"9210", "Betrag muss größer als 0 sein", nil}
	case tx.Amount.Currency != l.Currency:
		return nil, &ret{"9210", "Währung wird nicht unterstützt", nil}
	case !validIBAN(tx.Account.IBAN):
		return nil, &ret{"9210", "Empfänger-IBAN existiert nicht", nil}
	case d.scenario.CheckExecutionDate && pay.Date != "1999-01-01":
		return nil, &ret{"9150", "Ausführungsdatum darf nicht belegt werden", nil}
	case l.balance+cents(l.CreditLimit) < c:
		return nil, &ret{"9230", "Unzureichendes Guthaben des Kontos", nil}
	}
	return &booking{day(b.now()), -c, tx.Party.Name, tx.Account.IBAN, tx.BIC, strings.Join(tx.Purpose, " "), tx.EndToEnd}, nil
}

func checkTransfer(b *Bank, d *dialog, seg *wire.Segment) (string, *ret) {
	k, bad := transferOf(b, d, seg)
	if bad != nil {
		return "", bad
	}
	return fmt.Sprintf("Überweisung über %s an %s, IBAN %s", display(-k.cents, "EUR"), k.name, k.iban), nil
}

func (b *Bank) nextTask() string {
	b.taskSeq++
	return fmt.Sprintf("AUFTRAG-%06d", b.taskSeq)
}

func runTransfer(b *Bank, r *reply, d *dialog, seg *wire.Segment, ref int) {
	// Zwischen Auftrag und Freigabe kann sich der Kontostand geändert haben.
	k, bad := transferOf(b, d, seg)
	if bad != nil {
		r.add(ref, bad.code, bad.text)
		return
	}
	from := b.ledgerFor(d, seg)
	from.book(*k)
	for _, u := range b.cfg.Users {
		for _, l := range b.accounts[u.Login] {
			if l.IBAN == k.iban {
				l.book(booking{k.date, -k.cents, d.user.Name, from.IBAN, from.BIC, k.purpose, k.endToEnd})
			}
		}
	}
	task := b.nextTask()
	r.add(ref, "0010", "Auftrag zur Ausführung vorgemerkt")
	r.add(ref, "3070", "Auftrag wird unter Referenz "+task+" verarbeitet", task)
	if !d.scenario.OmitHICCS {
		r.data = append(r.data, wire.Out{Type: "HICCS", Version: 1, Ref: ref, Groups: []string{task}})
	}
}

func checkDebit(b *Bank, d *dialog, seg *wire.Segment) (string, *ret) {
	l := b.ledgerFor(d, seg)
	if l == nil {
		return "", badAccount
	}
	doc, bad := parsePain(seg)
	if bad != nil {
		return "", bad
	}
	if len(doc.Debits) != 1 || len(doc.Debits[0].Txs) != 1 {
		return "", &ret{"9170", "Tritt zu oft auf oder fehlt: HKDSE braucht genau eine Lastschrift", nil}
	}
	tx := doc.Debits[0].Txs[0]
	c, ok := parseCents(tx.Amount.Value)
	switch {
	case doc.Debits[0].Account.IBAN != l.IBAN:
		return "", &ret{"9210", "Keine Berechtigung für dieses Konto", nil}
	case !ok || c == 0:
		return "", &ret{"9210", "Betrag muss größer als 0 sein", nil}
	case !validIBAN(tx.Account.IBAN):
		return "", &ret{"9210", "IBAN des Zahlers existiert nicht", nil}
	}
	return fmt.Sprintf("Lastschrift über %s von %s, IBAN %s", display(c, l.Currency), tx.Party.Name, tx.Account.IBAN), nil
}

// runDebit nimmt die Lastschrift an. Gebucht wird nicht, die Fälligkeit liegt in der Zukunft.
func runDebit(b *Bank, r *reply, _ *dialog, _ *wire.Segment, ref int) {
	r.add(ref, "0010", "Auftrag entgegengenommen")
	r.data = append(r.data, wire.Out{Type: "HIDSE", Version: 1, Ref: ref, Groups: []string{b.nextTask()}})
}

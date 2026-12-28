// Package bank simuliert die Bankseite eines FinTS-3.0-Dialogs mit PIN/TAN.
package bank

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/larsdecker/fints/test-server/internal/wire"
)

const (
	maxPinAttempts = 3
	maxTanAttempts = 3
	maxLogEntries  = 200
)

// Bank hält den gesamten Zustand. Alle Methoden sind nebenläufig nutzbar.
type Bank struct {
	mu         sync.Mutex
	cfg        *Config
	now        func() time.Time
	active     string
	accounts   map[string][]*ledger // je Benutzer
	dialogs    map[string]*dialog
	challenges []*Challenge
	pinErrors  map[string]int
	faultHits  map[string]int
	log        []*LogEntry
	logSeq     int
	taskSeq    int
}

type dialog struct {
	id         string
	user       *User
	scenario   *Scenario
	loggedIn   bool
	vop        *vopCheck
	mediaOnly  bool // ohne Freigabe geöffnet, nur HKTAB ist erlaubt
	login      *Challenge
	lastMsg    int
	systemID   string
	touchdowns map[string]bool // Segmenttypen, für die eine Folgeseite aussteht
}

// Zustände einer Freigabe.
const (
	StatusPending  = "pending"
	StatusApproved = "approved"
	StatusRejected = "rejected"
	StatusExpired  = "expired"
	StatusDone     = "done"
)

// Challenge ist eine offene oder erledigte Freigabe (Push oder TAN).
type Challenge struct {
	ID        string    `json:"id"`
	User      string    `json:"user"`
	Device    string    `json:"device"`
	Kind      string    `json:"kind"`
	Method    string    `json:"method"`
	Subject   string    `json:"subject"`
	Text      string    `json:"text"`
	TAN       string    `json:"tan,omitempty"`
	Status    string    `json:"status"`
	CreatedAt time.Time `json:"createdAt"`
	ExpiresAt time.Time `json:"expiresAt"`
	Polls     int       `json:"polls"`
	Scenario  string    `json:"scenario"`

	dialogID string
	push     Push
	method   *TanMethod
	order    *wire.Segment // nil beim Login
	lastPoll time.Time
	failures int
	vopID    string // muss zusammen mit der Freigabe in HKVPA kommen
}

// LogEntry ist ein Nachrichtenpaar im Protokoll. PIN und TAN sind geschwärzt.
type LogEntry struct {
	ID       int       `json:"id"`
	Time     time.Time `json:"time"`
	Scenario string    `json:"scenario"`
	User     string    `json:"user"`
	Dialog   string    `json:"dialog"`
	Segments []string  `json:"segments"`
	Codes    []string  `json:"codes"`
	Hints    []string  `json:"hints"`
	Request  string    `json:"request"`
	Response string    `json:"response"`
}

// Result sagt der HTTP-Schicht, was sie senden soll.
type Result struct {
	Body       []byte
	HTTPStatus int
	Drop       bool
	Delay      time.Duration
}

// ErrNotFound meldet eine unbekannte Szenario- oder Freigabe-ID.
var ErrNotFound = errors.New("nicht gefunden")

// New erzeugt eine Bank mit den Startdaten aus cfg.
func New(cfg *Config) *Bank {
	b := &Bank{cfg: cfg, now: time.Now, active: cfg.Scenario}
	b.Reset()
	return b
}

// Reset stellt Konten, Sperren, Dialoge und Protokoll auf den Startzustand zurück.
func (b *Bank) Reset() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.accounts = map[string][]*ledger{}
	for _, u := range b.cfg.Users {
		for _, a := range u.Accounts {
			b.accounts[u.Login] = append(b.accounts[u.Login], newLedger(a, b.now()))
		}
	}
	b.dialogs = map[string]*dialog{}
	b.challenges = nil
	b.pinErrors = map[string]int{}
	b.faultHits = map[string]int{}
	b.log = nil
}

// SetScenario aktiviert ein Szenario für neue Dialoge ohne Szenario in der URL.
func (b *Bank) SetScenario(id string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.cfg.scenario(id) == nil {
		return ErrNotFound
	}
	b.active = id
	b.resetFaults(id)
	return nil
}

func (b *Bank) resetFaults(id string) {
	for k := range b.faultHits {
		if strings.HasPrefix(k, id+"/") {
			delete(b.faultHits, k)
		}
	}
}

// HasScenario prüft, ob es das Szenario gibt.
func (b *Bank) HasScenario(id string) bool { return b.cfg.scenario(id) != nil }

// Decide beantwortet eine Push-Freigabe; id "all" meint alle offenen. Liefert die Anzahl.
func (b *Bank) Decide(id string, approve bool) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	n := 0
	for _, c := range b.challenges {
		b.refresh(c)
		if c.Kind != KindPush || c.Status != StatusPending || (id != "all" && c.ID != id) {
			continue
		}
		c.Status = StatusRejected
		if approve {
			c.Status = StatusApproved
		}
		log.Printf("Push %s: %s", c.ID, c.Status)
		n++
	}
	if n == 0 && id != "all" {
		return 0, ErrNotFound
	}
	return n, nil
}

// refresh wendet das automatische Verhalten der App und den Ablauf an.
func (b *Bank) refresh(c *Challenge) {
	if c.Status != StatusPending {
		return
	}
	now := b.now()
	auto := c.CreatedAt.Add(time.Duration(c.push.AfterSeconds) * time.Second)
	if c.Kind == KindPush && c.push.Mode != PushManual && !now.Before(auto) && !auto.After(c.ExpiresAt) {
		c.Status = StatusApproved
		if c.push.Mode == PushReject {
			c.Status = StatusRejected
		}
	} else if !now.Before(c.ExpiresAt) {
		c.Status = StatusExpired
	}
}

// AccountState ist der sichtbare Stand eines Kontos.
type AccountState struct {
	User     string  `json:"user"`
	Name     string  `json:"name"`
	IBAN     string  `json:"iban"`
	Product  string  `json:"product"`
	Currency string  `json:"currency"`
	Balance  float64 `json:"balance"`
	Bookings int     `json:"bookings"`
}

// State ist die Momentaufnahme für Weboberfläche und API.
type State struct {
	Bank       BankInfo       `json:"bank"`
	Active     string         `json:"active"`
	Scenarios  []*Scenario    `json:"scenarios"`
	Challenges []Challenge    `json:"challenges"`
	Accounts   []AccountState `json:"accounts"`
	Locked     []string       `json:"locked"`
	Dialogs    int            `json:"openDialogs"`
	LastLog    int            `json:"lastLog"`
}

// Snapshot liefert den aktuellen Stand, neueste Freigaben zuerst.
func (b *Bank) Snapshot() State {
	b.mu.Lock()
	defer b.mu.Unlock()
	s := State{Bank: b.cfg.Bank, Active: b.active, Scenarios: b.cfg.Scenarios, Dialogs: len(b.dialogs), LastLog: b.logSeq,
		Challenges: []Challenge{}, Accounts: []AccountState{}, Locked: []string{}}
	for i := len(b.challenges) - 1; i >= 0 && len(s.Challenges) < 30; i-- {
		b.refresh(b.challenges[i])
		s.Challenges = append(s.Challenges, *b.challenges[i])
	}
	for _, u := range b.cfg.Users {
		for _, l := range b.accounts[u.Login] {
			s.Accounts = append(s.Accounts, AccountState{u.Login, u.Name, l.IBAN, l.Product, l.Currency, float64(l.balance) / 100, len(l.bookings)})
		}
		if b.pinErrors[u.Login] >= maxPinAttempts {
			s.Locked = append(s.Locked, u.Login)
		}
	}
	return s
}

// Log liefert alle Protokolleinträge mit einer ID größer als after.
func (b *Bank) Log(after int) []LogEntry {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := []LogEntry{}
	for _, e := range b.log {
		if e.ID > after {
			out = append(out, *e)
		}
	}
	return out
}

func randomID(n int) string {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		panic(err)
	}
	return strings.ToUpper(hex.EncodeToString(buf))
}

func (b *Bank) newChallenge(d *dialog, m *TanMethod, subject, text string, order *wire.Segment) *Challenge {
	ttl := d.scenario.Push.ExpireSeconds
	if ttl <= 0 {
		ttl = 300
	}
	now := b.now()
	c := &Challenge{ID: randomID(8), User: d.user.Login, Device: d.user.Device, Kind: m.Kind, Method: m.Name, Subject: subject, Text: text,
		Status: StatusPending, CreatedAt: now, ExpiresAt: now.Add(time.Duration(ttl) * time.Second), Scenario: d.scenario.ID,
		dialogID: d.id, push: d.scenario.Push, method: m, order: order}
	if m.Kind != KindPush {
		c.TAN = d.user.TAN
	}
	b.challenges = append(b.challenges, c)
	if len(b.challenges) > maxLogEntries {
		b.challenges = b.challenges[1:]
	}
	if m.Kind == KindPush {
		log.Printf("Push an %s: %s [%s, Modus %s]", d.user.Device, text, c.ID, c.push.Mode)
	} else {
		log.Printf("TAN für %s: %s (%s)", d.user.Login, c.TAN, text)
	}
	return c
}

// --- Antwort aufbauen -------------------------------------------------------

type ret struct {
	code, text string
	params     []string
}

type reply struct {
	dialogID string
	msgNo    int
	global   []ret
	rets     map[int][]ret // je Segmentnummer der Anfrage
	order    []int
	data     []wire.Out
	hints    []string
}

func (r *reply) add(ref int, code, text string, params ...string) {
	if _, ok := r.rets[ref]; !ok {
		r.order = append(r.order, ref)
	}
	r.rets[ref] = append(r.rets[ref], ret{code, text, params})
}

func (r *reply) hint(format string, a ...any) { r.hints = append(r.hints, fmt.Sprintf(format, a...)) }

func (r *reply) hasError() bool {
	for _, list := range r.rets {
		for _, x := range list {
			if x.code[0] == '9' {
				return true
			}
		}
	}
	return false
}

func (r *reply) codes() []string {
	var out []string
	for _, x := range r.global {
		out = append(out, x.code)
	}
	for _, ref := range r.order {
		for _, x := range r.rets[ref] {
			out = append(out, x.code)
		}
	}
	return out
}

func encodeRets(typ string, ref int, list []ret) wire.Out {
	o := wire.Out{Type: typ, Version: 2, Ref: ref}
	for _, x := range list {
		elems := []string{x.code, "", wire.T(x.text)}
		for _, p := range x.params {
			elems = append(elems, wire.T(p))
		}
		o.Groups = append(o.Groups, wire.G(elems...))
	}
	return o
}

func (b *Bank) encode(r *reply, d *dialog) (raw []byte, readable string) {
	if len(r.global) == 0 {
		if r.hasError() {
			r.global = []ret{{"9050", "Teilweise fehlerhaft", nil}}
		} else {
			r.global = []ret{{"0010", "Nachricht entgegengenommen", nil}}
		}
	}
	refs := append([]int(nil), r.order...)
	sort.Ints(refs)
	login, sysID := "", "0"
	if d != nil {
		login, sysID = d.user.Login, d.systemID
	}
	now := b.now()
	stamp := wire.G("1", now.Format("20060102"), now.Format("150405"))
	key := func(kind string) string {
		return wire.G("280", b.cfg.Bank.BLZ, wire.T(login), kind, "0", "0")
	}
	secRef := strconv.Itoa(1000000 + int(now.UnixNano()%8999999))

	inner := []wire.Out{
		{Type: "HNSHK", Version: 4, Groups: []string{"PIN:1", "999", secRef, "1", "1", wire.G("2", "", wire.T(sysID)), "1", stamp, "1:999:1", "6:10:16", key("S")}},
		encodeRets("HIRMG", 0, r.global),
	}
	for _, ref := range refs {
		inner = append(inner, encodeRets("HIRMS", ref, r.rets[ref]))
	}
	inner = append(inner, r.data...)
	inner = append(inner, wire.Out{Type: "HNSHA", Version: 2, Groups: []string{secRef}})

	var body, lines strings.Builder
	for i, o := range inner {
		s := o.Encode(i + 2)
		body.WriteString(s)
		lines.WriteString(printable(s) + "\n")
	}
	no := strconv.Itoa(r.msgNo)
	tail := wire.Out{Type: "HNVSK", Version: 3, Groups: []string{"PIN:1", "998", "1", wire.G("1", "", wire.T(sysID)), stamp,
		"2:2:13:" + wire.B(make([]byte, 8)) + ":5:1", key("V"), "0"}}.Encode(998) +
		wire.Out{Type: "HNVSD", Version: 1, Groups: []string{wire.B([]byte(body.String()))}}.Encode(999) +
		wire.Out{Type: "HNHBS", Version: 1, Groups: []string{no}}.Encode(len(inner)+2)
	head := func(size int) string {
		return wire.Out{Type: "HNHBK", Version: 3, Groups: []string{fmt.Sprintf("%012d", size), "300", wire.T(r.dialogID), no, wire.G(wire.T(r.dialogID), no)}}.Encode(1)
	}
	h := head(len(head(0)) + len(tail))
	return []byte(h + tail), printable(h) + "\n" + lines.String()
}

// printable macht ein kodiertes Segment lesbar: UTF-8, keine Steuerzeichen, begrenzte Länge.
func printable(s string) string {
	const limit = 4000
	cut := ""
	if len(s) > limit {
		cut = fmt.Sprintf(" … (%d Bytes)", len(s))
		s = s[:limit]
	}
	return strings.Map(func(r rune) rune {
		if (r < 32 && r != '\n' && r != '\r') || (r >= 127 && r < 160) {
			return '·'
		}
		return r
	}, wire.ToUTF8(s)) + cut
}

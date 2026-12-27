package bank

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/larsdecker/fints/test-server/internal/wire"
)

// kunde ist ein minimaler Client, der sich genau an die Spezifikation hält.
type kunde struct {
	t        *testing.T
	b        *Bank
	scenario string
	dialog   string
	msg      int
	pin, tan string
	secFunc  string
}

func newBank(t *testing.T) (*Bank, *time.Time) {
	t.Helper()
	cfg, err := LoadConfig("")
	if err != nil {
		t.Fatal(err)
	}
	b := New(cfg)
	now := time.Date(2026, 3, 15, 12, 0, 0, 0, time.UTC)
	b.now = func() time.Time { return now }
	b.Reset()
	return b, &now
}

func newKunde(t *testing.T, b *Bank, scenario string) *kunde {
	return &kunde{t: t, b: b, scenario: scenario, dialog: "0", pin: "12345", secFunc: "921"}
}

type antwort struct {
	t    *testing.T
	segs []*wire.Segment
}

func (a antwort) find(typ string) *wire.Segment {
	for _, s := range a.segs {
		if s.Type == typ {
			return s
		}
	}
	return nil
}

func (a antwort) has(code string) bool {
	for _, s := range a.segs {
		if s.Type == "HIRMG" || s.Type == "HIRMS" {
			for _, g := range s.Groups {
				if g[0] == code {
					return true
				}
			}
		}
	}
	return false
}

func (a antwort) want(codes ...string) antwort {
	a.t.Helper()
	for _, c := range codes {
		if !a.has(c) {
			var got []string
			for _, s := range a.segs {
				if strings.HasPrefix(s.Type, "HIRM") {
					got = append(got, fmt.Sprint(s.Type, s.Groups))
				}
			}
			a.t.Fatalf("Code %s fehlt, erhalten: %v", c, got)
		}
	}
	return a
}

func (k *kunde) send(segs ...string) antwort {
	k.t.Helper()
	k.msg++
	inner := fmt.Sprintf("HNSHK:2:4+PIN:2+%s+77+1+1+1::0+1+1:20260315:120000+1:999:1+6:10:16+280:12345678:max:S:0:0'", k.secFunc)
	for i, s := range segs {
		inner += strings.Replace(s, "#", strconv.Itoa(i+3), 1) + "'"
	}
	sig := k.pin
	if k.tan != "" {
		sig += ":" + k.tan
	}
	inner += fmt.Sprintf("HNSHA:%d:2+77++%s'", len(segs)+3, sig)
	tail := "HNVSK:998:3+PIN:2+998+1+1::0+1:20260315:120000+2:2:13:@8@00000000:5:1+280:12345678:max:V:0:0+0'" +
		"HNVSD:999:1+" + wire.B([]byte(inner)) + "'" + fmt.Sprintf("HNHBS:%d:1+%d'", len(segs)+4, k.msg)
	head := func(n int) string { return fmt.Sprintf("HNHBK:1:3+%012d+300+%s+%d'", n, k.dialog, k.msg) }
	raw := head(len(head(0))+len(tail)) + tail
	res := k.b.Handle(k.scenario, []byte(raw))
	outer, err := wire.Parse(res.Body)
	if err != nil {
		k.t.Fatal(err)
	}
	if size, _ := strconv.Atoi(outer[0].Get(0, 0)); size != len(res.Body) {
		k.t.Fatalf("HNHBK nennt %d Bytes, gesendet wurden %d", size, len(res.Body))
	}
	k.dialog = outer[0].Get(2, 0)
	for _, s := range outer {
		if s.Type == "HNVSD" {
			segs, err := wire.Parse([]byte(s.Get(0, 0)))
			if err != nil {
				k.t.Fatal(err)
			}
			for i, x := range segs {
				if x.No != i+2 {
					k.t.Fatalf("Segmentnummer %d von %s, erwartet %d", x.No, x.Type, i+2)
				}
			}
			return antwort{k.t, segs}
		}
	}
	k.t.Fatal("HNVSD fehlt")
	return antwort{}
}

func (k *kunde) init() antwort {
	k.t.Helper()
	return k.send("HKIDN:#:2+280:12345678+max+0+1", "HKVVB:#:3+0+0+1+test+1", "HKTAN:#:7+4+HKIDN")
}

func (k *kunde) poll(ref string) antwort {
	k.t.Helper()
	return k.send("HKTAN:#:7+S++++" + ref + "+N")
}

func (b *Bank) hintsForTest() string {
	var all []string
	for _, e := range b.Log(0) {
		all = append(all, e.Hints...)
	}
	return strings.Join(all, "\n")
}

func TestStrictPushLogin(t *testing.T) {
	b, now := newBank(t)
	k := newKunde(t, b, "streng")
	a := k.init().want("3955", "3050", "3920")
	if a.has("0030") {
		t.Error("0030 gehört nicht zum Push-Verfahren")
	}
	ref := a.find("HITAN").Get(2, 0)
	k.send("HKSPA:#:1").want("9120")
	*now = now.Add(time.Second)
	k.poll(ref).want("3956")
	*now = now.Add(time.Second)
	k.poll(ref).want("0020")
	if n := len(k.send("HKSPA:#:1").want("0020").find("HISPA").Groups); n != 3 {
		t.Errorf("%d Konten", n)
	}
	if h := b.hintsForTest(); h != "" {
		t.Errorf("ein spezifikationstreuer Client bekommt Hinweise: %s", h)
	}
	k.msg-- // Nummer wiederholen
	k.send("HKSPA:#:1").want("9800", "9120")
	k.send("HKSPA:#:1").want("9800")
}

// Auch eine mit Fehlercode beantwortete Nachricht verbraucht ihre Nummer.
func TestFaultConsumesMessageNumber(t *testing.T) {
	for _, strict := range []bool{true, false} {
		b, _ := newBank(t)
		s := b.cfg.scenario("ohne-tan")
		s.StrictMessageNumbers = strict
		s.Faults = []Fault{{On: "HKSPA", Times: 1, Code: "9010", Message: "Verarbeitung nicht möglich"}}
		k := newKunde(t, b, "ohne-tan")
		k.init().want("0020")
		k.send("HKSPA:#:1").want("9010")
		k.send("HKSPA:#:1").want("0020")
		if h := b.hintsForTest(); h != "" {
			t.Errorf("strict=%v, unerwartete Hinweise: %s", strict, h)
		}
	}

	// Eine falsche Nummer wird auch dann abgelehnt, wenn eine Störung greift.
	b, _ := newBank(t)
	s := b.cfg.scenario("ohne-tan")
	s.StrictMessageNumbers = true
	s.Faults = []Fault{{On: "HKSPA", Code: "9010", Message: "Verarbeitung nicht möglich"}}
	k := newKunde(t, b, "ohne-tan")
	k.init().want("0020")
	k.msg--
	k.send("HKSPA:#:1").want("9800", "9120")
}

func TestHitansFieldCounts(t *testing.T) {
	b, _ := newBank(t)
	for layout, fields := range map[string]int{HitansSpec: 26, HitansLegacy: 21} {
		s := &Scenario{ID: "x", TanMethods: []string{"push", "push"}, Hitans: layout}
		segs, err := wire.Parse([]byte(b.hitans(s, 1).Encode(1)))
		if err != nil {
			t.Fatal(err)
		}
		if got := segs[0].Get(3, 3+fields); got != "921" {
			t.Errorf("%s: das zweite Verfahren beginnt nicht nach %d Feldern (dort steht %q)", layout, fields, got)
		}
	}
}

func TestPaging(t *testing.T) {
	for _, typ := range []string{"HKKAZ", "HKCAZ"} {
		b, _ := newBank(t)
		k := newKunde(t, b, "viele-seiten")
		k.init().want("3076")
		account := b.accounts["max"][0].IBAN + ":TESTDE00XXX:1000000001::280:12345678"
		order, entry := "HKKAZ:#:7+"+account+"+N+20251205+20260315++", ":61:"
		if typ == "HKCAZ" {
			order, entry = "HKCAZ:#:1+"+account+"+"+wire.T(camt052)+"+N+20251205+20260315++", "<Ntry>"
		}
		var counts []int
		touchdown := ""
		for {
			a := k.send(order + touchdown).want("0020")
			seg := a.find("HI" + typ[2:])
			counts = append(counts, strings.Count(seg.Get(len(seg.Groups)-1, 0), entry))
			touchdown = ""
			for _, s := range a.segs {
				for _, g := range s.Groups {
					if s.Type == "HIRMS" && g[0] == "3040" {
						touchdown = g[3]
					}
				}
			}
			if touchdown == "" {
				break
			}
		}
		if fmt.Sprint(counts) != "[5 5 5]" {
			t.Errorf("%s: Umsätze je Seite %v", typ, counts)
		}
		k.send(order + "SEITE-99").want("9210")
	}
}

func TestTanAttemptsAndReplay(t *testing.T) {
	b, _ := newBank(t)
	k := newKunde(t, b, "tan-login")
	k.secFunc = "920"
	ref := k.init().want("0030").find("HITAN").Get(2, 0)
	k.tan = "123456"
	confirm := "HKTAN:#:7+2++++" + ref + "+N"
	k.send(confirm).want("0020")
	k.send(confirm).want("9210") // eine Freigabe gilt nur einmal
	k.tan = ""

	k = newKunde(t, b, "tan-login")
	k.secFunc = "920"
	ref = k.init().find("HITAN").Get(2, 0)
	k.tan = "falsch"
	for i := 0; i < 2; i++ {
		if k.send("HKTAN:#:7+2++++" + ref + "+N").want("9941").has("9800") {
			t.Fatal("Dialog zu früh beendet")
		}
	}
	k.send("HKTAN:#:7+2++++"+ref+"+N").want("9941", "9800")
}

func TestOrderWithoutHktanNeedsSCA(t *testing.T) {
	b, _ := newBank(t)
	k := newKunde(t, b, "push-alles")
	k.send("HKIDN:#:2+280:12345678+max+0+1", "HKVVB:#:3+0+0+1+test+1").want("9800", "9075")
}

func TestTransferChecks(t *testing.T) {
	b, _ := newBank(t)
	iban := b.accounts["max"][0].IBAN
	order := func(from, amount, to string) string {
		xml := `<Document><CstmrCdtTrfInitn><PmtInf><ReqdExctnDt>1999-01-01</ReqdExctnDt><DbtrAcct><Id><IBAN>` + from + `</IBAN></Id></DbtrAcct><CdtTrfTxInf><Amt><InstdAmt Ccy="EUR">` +
			amount + `</InstdAmt></Amt><Cdtr><Nm>X</Nm></Cdtr><CdtrAcct><Id><IBAN>` + to + `</IBAN></Id></CdtrAcct></CdtTrfTxInf></PmtInf></CstmrCdtTrfInitn></Document>`
		return "HKCCS:#:1+" + iban + ":TESTDE00XXX+" + wire.T(pain001) + "+" + wire.B([]byte(xml))
	}
	k := newKunde(t, b, "ohne-tan")
	k.init()
	good := partner(1)
	k.send(order(iban, "4482.18", good)).want("9230")
	k.send(order(iban, "0", good)).want("9210")
	k.send(order(iban, "-5", good)).want("9210")
	k.send(order(iban, "1.005", good)).want("9210")
	k.send(order(iban, "1", "DE00123")).want("9210")
	k.send(order(good, "1", good)).want("9210")
	k.send(order(iban, "4482.17", good)).want("0010", "3070")
	if got := b.accounts["max"][0].balance; got != -100000 {
		t.Errorf("Saldo %d", got)
	}
}

func TestBrokenInputDoesNotPanic(t *testing.T) {
	b, _ := newBank(t)
	for _, in := range []string{"", "x", "HNHBK:1:3'", "HNHBK:1:3+1+300+0+1'HNHBS:2:1+1'", "HNVSD:1:1+@3@A:1'", "HNHBK:1:3+1+300+0+1'HNVSD:2:1'HNHBS:3:1+1'"} {
		if res := b.Handle("", []byte(in)); !strings.Contains(string(res.Body), "9110") {
			t.Errorf("%q: %s", in, res.Body)
		}
	}
	k := newKunde(t, b, "ohne-tan")
	k.init()
	for _, typ := range []string{"HKSPA", "HKSAL", "HKKAZ", "HKCAZ", "HKCDB", "HKWPD", "HKCCS", "HKDSE", "HKTAN", "HKXYZ"} {
		for _, v := range []string{"1", "6", "7"} {
			k.send(typ + ":#:" + v)
			k.send(typ + ":#:" + v + "+" + b.accounts["max"][0].IBAN)
		}
	}
}

func TestParallelDialogs(t *testing.T) {
	b, _ := newBank(t)
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			k := newKunde(t, b, "push-login")
			ref := k.init().find("HITAN").Get(2, 0)
			if _, err := b.Decide(ref, true); err != nil {
				t.Error(err)
			}
			b.Snapshot()
			if !k.poll(ref).has("0020") {
				t.Error("Login nicht bestätigt")
			}
		}()
	}
	wg.Wait()
}

func TestConfigFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "c.json")
	write := func(s string) {
		if err := os.WriteFile(path, []byte(s), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(`{"scenario":"eigenes","scenarios":[{"id":"eigenes","title":"E","tanMethods":["push"],"tanFor":["login"]}]}`)
	cfg, err := LoadConfig(path)
	if err != nil || cfg.scenario("eigenes") == nil || cfg.scenario("ohne-tan") == nil {
		t.Fatalf("%v", err)
	}
	for _, bad := range []string{`{"scenario":"fehlt"}`, `{"tippfehler":1}`, `{"scenarios":[{"id":"x","tanMethods":["nix"]}]}`,
		`{"scenarios":[{"id":"x","tanMethods":["push"],"push":{"codes":["1234"]}}]}`, `{"scenarios":[{"id":"x","tanMethods":["push"],"versions":{"HKSAL":[9]}}]}`} {
		write(bad)
		if _, err := LoadConfig(path); err == nil {
			t.Errorf("%s: Fehler erwartet", bad)
		}
	}
}

func TestTanMediaWithoutLoginApproval(t *testing.T) {
	b, _ := newBank(t)
	k := newKunde(t, b, "push-login")
	k.send("HKIDN:3:2+280:12345678+max+SYS1+1", "HKVVB:4:3+42+1+0+test+1", "HKTAN:5:7+4+HKTAB").want("3076")
	media := k.send("HKTAB:3:5+0+A").want("0020").find("HITAB")
	if media == nil || media.Text(1, 12) != "" || media.Text(1, 13) != "Handy von Max" {
		t.Fatalf("HITAB falsch: %+v", media)
	}
	// Der Dialog ist nicht freigegeben, andere Aufträge bleiben gesperrt.
	k.send("HKSPA:3:1").want("9120")
}

func TestParametersOnlyWhenOutdated(t *testing.T) {
	for versions, want := range map[string][2]bool{"42+1": {false, false}, "41+1": {true, false}, "42+0": {false, true}, "0+0": {true, true}} {
		b, _ := newBank(t)
		a := newKunde(t, b, "ohne-tan").send("HKIDN:3:2+280:12345678+max+SYS1+1", "HKVVB:4:3+"+versions+"+0+test+1")
		if got := [2]bool{a.find("HIBPA") != nil, a.find("HIUPA") != nil}; got != want {
			t.Errorf("%s: BPD/UPD %v, erwartet %v", versions, got, want)
		}
	}
}

func vopOrder(b *Bank, name, amount string) string {
	from, to := b.accounts["max"][0].IBAN, b.accounts["erika"][0].IBAN
	xml := `<Document><CstmrCdtTrfInitn><PmtInf><ReqdExctnDt>1999-01-01</ReqdExctnDt><DbtrAcct><Id><IBAN>` + from + `</IBAN></Id></DbtrAcct><CdtTrfTxInf><Amt><InstdAmt Ccy="EUR">` +
		amount + `</InstdAmt></Amt><Cdtr><Nm>` + name + `</Nm></Cdtr><CdtrAcct><Id><IBAN>` + to + `</IBAN></Id></CdtrAcct></CdtTrfTxInf></PmtInf></CstmrCdtTrfInitn></Document>`
	return "HKCCS:#:1+" + from + ":TESTDE00XXX+" + wire.T(pain001) + "+" + wire.B([]byte(xml))
}

func TestVop(t *testing.T) {
	const tan = "HKTAN:#:7+4+HKCCS"
	vpp := "HKVPP:#:1+" + wire.T(pain002)
	start := func(scenario string) (*Bank, *kunde, int64) {
		b, _ := newBank(t)
		k := newKunde(t, b, scenario)
		k.secFunc = "920"
		k.init().want("3076")
		return b, k, b.accounts["max"][0].balance
	}
	unchanged := func(b *Bank, before int64) {
		t.Helper()
		if got := b.accounts["max"][0].balance; got != before {
			t.Fatalf("Saldo %d statt %d", got, before)
		}
	}

	b, k, before := start("namensabgleich")
	k.send(vopOrder(b, "Erika Musterfrau", "1"), tan).want("9076")
	k.send(vpp, vopOrder(b, "Erika Musterfrau", "1"), tan).want("0025", "3091", "0030")
	res := k.send(vpp, vopOrder(b, "Erik Musterfrau", "1"), tan).want("3090", "3945").find("HIVPP")
	if res.Get(5, 4) != "RVMC" || res.Text(5, 2) != "Erika Musterfrau" {
		t.Fatalf("HIVPP %v", res.Groups)
	}
	vpa := "HKVPA:#:1+" + wire.B([]byte(res.Get(0, 0)))
	k.send("HKVPA:#:1+@1@X", vopOrder(b, "Erik Musterfrau", "1"), tan).want("9010")
	k.send(vpa, vopOrder(b, "Erik Musterfrau", "2"), tan).want("9010")
	ref := k.send(vpa, vopOrder(b, "Erik Musterfrau", "1"), tan).want("0030").find("HITAN").Get(2, 0)
	k.send(vpa, vopOrder(b, "Erik Musterfrau", "1"), tan).want("9210")
	unchanged(b, before)
	k.tan = "123456"
	k.send("HKTAN:#:7+2++++" + ref + "+N").want("3070")
	unchanged(b, before-100)

	b, k, before = start("namensabgleich-hkvpa")
	a := k.send(vpp, vopOrder(b, "Erika Musterfrau", "1"), tan).want("0025", "0030")
	if a.has("3091") {
		t.Fatal("3091 nicht erwartet")
	}
	ref = a.find("HITAN").Get(2, 0)
	k.tan = "123456"
	k.send("HKTAN:#:7+2++++" + ref + "+N").want("9210")
	unchanged(b, before)
	k.send("HKVPA:#:1+"+wire.B([]byte(a.find("HIVPP").Get(0, 0))), "HKTAN:#:7+2++++"+ref+"+N").want("3070")
	unchanged(b, before-100)
}

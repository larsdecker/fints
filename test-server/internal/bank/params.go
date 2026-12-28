package bank

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"sort"
	"strconv"
	"strings"

	"github.com/larsdecker/fints/test-server/internal/wire"
)

const (
	bpdVersion  = 42
	updVersion  = 1
	pain001     = "urn:iso:std:iso:20022:tech:xsd:pain.001.001.03"
	pain008     = "urn:iso:std:iso:20022:tech:xsd:pain.008.001.02"
	camt052     = "urn:iso:std:iso:20022:tech:xsd:camt.052.001.08"
	historyDays = 365
)

// versions liefert die angebotenen Versionen eines Geschäftsvorfalls.
func (s *Scenario) versions(typ string) []int {
	if v, ok := s.Versions[typ]; ok {
		return v
	}
	return operations[typ].versions
}

func paramSegment(typ string) string { return "HI" + typ[2:] + "S" }

// bpd baut die Bankparameterdaten für das Szenario.
func (b *Bank) bpd(d *dialog, ref int) []wire.Out {
	s := d.scenario
	var types []string
	for typ := range operations {
		if s.offers(typ) {
			types = append(types, typ)
		}
	}
	sort.Strings(types)
	out := []wire.Out{{Type: "HIBPA", Version: 3, Ref: ref, Groups: []string{
		strconv.Itoa(bpdVersion), wire.G("280", b.cfg.Bank.BLZ), wire.T(b.cfg.Bank.Name), strconv.Itoa(len(types)), "1", "300", "0"}}}
	pins := []string{"5", "20", "6", "Benutzername", ""}
	for _, typ := range types {
		// fints-lib leitet aus der Anzahl der Signaturen ab, ob eine TAN nötig ist.
		sig, jn := "0", "N"
		if s.needsTan(typ) {
			sig, jn = "1", "J"
		}
		pins = append(pins, typ, jn)
		for _, v := range s.versions(typ) {
			groups := []string{"1", sig, "0"}
			if p := operations[typ].params; p != "" {
				groups = append(groups, p)
			}
			out = append(out, wire.Out{Type: paramSegment(typ), Version: v, Ref: ref, Groups: groups})
		}
	}
	out = append(out, wire.Out{Type: "HIPINS", Version: 1, Ref: ref, Groups: []string{"1", "1", "0", strings.Join(pins, ":")}})
	return append(out, b.hitans(s, ref))
}

// upd baut die Userparameterdaten.
func (b *Bank) upd(d *dialog, ref int) []wire.Out {
	u := d.user
	out := []wire.Out{{Type: "HIUPA", Version: 4, Ref: ref, Groups: []string{wire.T(u.Login), strconv.Itoa(updVersion), "0", wire.T(u.Name)}}}
	for _, l := range b.accounts[u.Login] {
		limit := ""
		if l.CreditLimit > 0 {
			limit = wire.G("K", amount(cents(l.CreditLimit)), l.Currency)
		}
		groups := []string{b.ktv(l), l.IBAN, wire.T(u.Login), strconv.Itoa(l.Type), l.Currency, wire.T(u.Name), "", wire.T(l.Product), limit}
		var types []string
		for typ, op := range operations {
			if typ != "HKTAB" && !isVop(typ) && !contains(d.scenario.Disable, typ) && (op.depot == l.isDepot() || typ == "HKSPA") {
				types = append(types, typ)
			}
		}
		sort.Strings(types)
		for _, typ := range types {
			groups = append(groups, typ+":1")
		}
		out = append(out, wire.Out{Type: "HIUPD", Version: 6, Ref: ref, Groups: groups})
	}
	return out
}

func (b *Bank) ktv(l *ledger) string { return wire.G(l.Number, "", "280", b.cfg.Bank.BLZ) }
func (b *Bank) kti(l *ledger) string {
	return wire.G(l.IBAN, l.BIC, l.Number, "", "280", b.cfg.Bank.BLZ)
}

// hitans beschreibt die TAN-Verfahren des Szenarios.
func (b *Bank) hitans(s *Scenario, ref int) wire.Out {
	elems := []string{"J", "N", "0"}
	for _, id := range s.TanMethods {
		m := b.cfg.method(id)
		dk, inputLen, format := "", "6", "1"
		poll := []string{"", "", "", "", ""}
		if m.Kind == KindPush {
			// Längen und Format sind bei Decoupled laut Spezifikation nicht zu belegen.
			dk, inputLen, format = "Decoupled", "", ""
			poll = []string{strconv.Itoa(m.MaxPolls), strconv.Itoa(m.FirstPollSecond), strconv.Itoa(m.NextPollSecond), "J", "J"}
		}
		head := []string{m.SecurityFunction, "2", wire.T("TEST" + strings.ToUpper(m.ID)), dk, "", wire.T(m.Name), inputLen, format, wire.T(m.Name), "2048"}
		elems = append(elems, head...)
		elems = append(elems, "N", "1", "N", "0", "0", "N", "N", "00", "0", "N", "1")
		if s.Hitans == HitansSpec {
			elems = append(elems, poll...)
		}
	}
	version := 7
	if s.Hitans == HitansLegacy {
		version = 6
	}
	return wire.Out{Type: "HITANS", Version: version, Ref: ref, Groups: []string{"1", "1", "0", wire.G(elems...)}}
}

// hitan baut die Antwort auf HKTAN; c ist nur bei einer neuen Freigabe gesetzt.
func hitan(tan *wire.Segment, process, ref, challenge string, c *Challenge) wire.Out {
	groups := []string{process, "", wire.T(ref), wire.T(challenge)}
	if c != nil {
		image := ""
		if c.Kind == KindPhoto {
			image = wire.B(hhdUC(PhotoPNG(c.ID)))
		}
		groups = append(groups, image, wire.G(c.ExpiresAt.Format("20060102"), c.ExpiresAt.Format("150405")), wire.T(c.Device))
	}
	return wire.Out{Type: "HITAN", Version: tan.Version, Ref: tan.No, Groups: groups}
}

// hhdUC verpackt ein PNG im Matrixcode-Format: Länge und MIME-Typ, Länge und Bild.
func hhdUC(img []byte) []byte {
	const mime = "image/png"
	out := binary.BigEndian.AppendUint16(nil, uint16(len(mime)))
	out = append(out, mime...)
	out = binary.BigEndian.AppendUint16(out, uint16(len(img)))
	return append(out, img...)
}

// PhotoPNG zeichnet ein buntes Muster, das von der Freigabe-ID abhängt.
func PhotoPNG(id string) []byte {
	const cells, size = 16, 10
	palette := color.Palette{color.White, color.RGBA{220, 40, 40, 255}, color.RGBA{30, 150, 70, 255}, color.RGBA{40, 70, 200, 255}}
	img := image.NewPaletted(image.Rect(0, 0, cells*size, cells*size), palette)
	seed := uint32(2166136261)
	for _, c := range []byte(id) {
		seed = (seed ^ uint32(c)) * 16777619
	}
	for y := 0; y < cells; y++ {
		for x := 0; x < cells; x++ {
			seed = seed*1664525 + 1013904223
			for i := 0; i < size*size; i++ {
				img.SetColorIndex(x*size+i%size, y*size+i/size, uint8(seed>>28)%4)
			}
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		panic(err) // Schreiben in den Speicher schlägt nicht fehl
	}
	return buf.Bytes()
}

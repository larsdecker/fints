// Package wire kodiert und dekodiert die FinTS-3.0-Syntax.
//
// Auf der Leitung ist FinTS ISO-8859-1. Geparste Elemente bleiben deshalb rohe
// Latin-1-Bytes in einem string; ToUTF8 wandelt sie für die Anzeige um.
package wire

import (
	"bytes"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Segment ist ein geparstes Segment. Groups enthält die Datenelementgruppen ohne Segmentkopf.
type Segment struct {
	Type    string
	No      int
	Version int
	Ref     int
	Groups  [][]string
}

// Get liefert das Element e der Gruppe g oder "" wenn es fehlt.
func (s *Segment) Get(g, e int) string {
	if g < len(s.Groups) && e < len(s.Groups[g]) {
		return s.Groups[g][e]
	}
	return ""
}

// Text ist Get, umgewandelt nach UTF-8.
func (s *Segment) Text(g, e int) string { return ToUTF8(s.Get(g, e)) }

// Parse zerlegt eine Nachricht in Segmente.
func Parse(in []byte) ([]*Segment, error) {
	var (
		segs   []*Segment
		groups [][]string
		elems  []string
		cur    []byte
		dirty  bool
	)
	endElem := func() { elems = append(elems, string(cur)); cur = nil }
	endGroup := func() { endElem(); groups = append(groups, elems); elems = nil }
	for i := 0; i < len(in); i++ {
		c := in[i]
		dirty = true
		switch c {
		case '?':
			i++
			if i >= len(in) {
				return nil, errors.New("Nachricht endet mitten in einer Escape-Sequenz")
			}
			cur = append(cur, in[i])
		case '@':
			end := bytes.IndexByte(in[i+1:], '@')
			if end < 0 {
				return nil, fmt.Errorf("Binärlänge an Position %d nicht abgeschlossen", i)
			}
			n, err := strconv.Atoi(string(in[i+1 : i+1+end]))
			start := i + 1 + end + 1
			if err != nil || n < 0 || n > len(in)-start {
				return nil, fmt.Errorf("ungültige Binärlänge %q an Position %d", in[i+1:i+1+end], i)
			}
			cur = append(cur, in[start:start+n]...)
			i = start + n - 1
		case ':':
			endElem()
		case '+':
			endGroup()
		case '\'':
			endGroup()
			seg, err := newSegment(groups)
			if err != nil {
				return nil, err
			}
			segs = append(segs, seg)
			groups, dirty = nil, false
		default:
			cur = append(cur, c)
		}
	}
	if dirty {
		return nil, errors.New("letztes Segment ist nicht mit ' abgeschlossen")
	}
	if len(segs) == 0 {
		return nil, errors.New("leere Nachricht")
	}
	return segs, nil
}

func newSegment(groups [][]string) (*Segment, error) {
	h := groups[0]
	if len(h) < 3 {
		return nil, fmt.Errorf("unvollständiger Segmentkopf %q", strings.Join(h, ":"))
	}
	no, err1 := strconv.Atoi(h[1])
	ver, err2 := strconv.Atoi(h[2])
	if err1 != nil || err2 != nil {
		return nil, fmt.Errorf("ungültiger Segmentkopf %q", strings.Join(h, ":"))
	}
	s := &Segment{Type: h[0], No: no, Version: ver, Groups: groups[1:]}
	if len(h) > 3 {
		s.Ref, _ = strconv.Atoi(h[3])
	}
	return s, nil
}

// Out ist ein Segment, das gesendet werden soll. Die Gruppen sind bereits kodiert.
type Out struct {
	Type    string
	Version int
	Ref     int
	Groups  []string
}

// Encode serialisiert das Segment mit der angegebenen Segmentnummer.
func (o Out) Encode(no int) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s:%d:%d", o.Type, no, o.Version)
	if o.Ref > 0 {
		fmt.Fprintf(&b, ":%d", o.Ref)
	}
	groups := o.Groups
	for len(groups) > 0 && groups[len(groups)-1] == "" {
		groups = groups[:len(groups)-1]
	}
	for _, g := range groups {
		b.WriteByte('+')
		b.WriteString(g)
	}
	b.WriteByte('\'')
	return b.String()
}

var escaper = strings.NewReplacer("?", "??", "+", "?+", ":", "?:", "'", "?'", "@", "?@")

// Escape maskiert die Steuerzeichen eines bereits in Latin-1 vorliegenden Werts.
func Escape(latin1 string) string { return escaper.Replace(latin1) }

// T kodiert einen UTF-8-Text als Datenelement.
func T(s string) string { return Escape(ToLatin1(s)) }

// B kodiert Binärdaten als Datenelement.
func B(data []byte) string { return "@" + strconv.Itoa(len(data)) + "@" + string(data) }

// G fasst bereits kodierte Elemente zu einer Gruppe zusammen.
func G(elems ...string) string {
	for len(elems) > 0 && elems[len(elems)-1] == "" {
		elems = elems[:len(elems)-1]
	}
	return strings.Join(elems, ":")
}

// ToLatin1 wandelt UTF-8 in ISO-8859-1; nicht darstellbare Zeichen werden zu ".".
func ToLatin1(s string) string {
	b := make([]byte, 0, len(s))
	for _, r := range s {
		if r > 0xff {
			r = '.'
		}
		b = append(b, byte(r))
	}
	return string(b)
}

// ToUTF8 wandelt ISO-8859-1 in UTF-8.
func ToUTF8(s string) string {
	r := make([]rune, len(s))
	for i := 0; i < len(s); i++ {
		r[i] = rune(s[i])
	}
	return string(r)
}

// XMLToUTF8 lässt gültiges UTF-8 unverändert und behandelt alles andere als Latin-1.
func XMLToUTF8(s string) (out string, wasLatin1 bool) {
	if utf8.ValidString(s) {
		return s, false
	}
	return ToUTF8(s), true
}

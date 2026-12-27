package wire

import "testing"

func TestParseBinaryAndEscapes(t *testing.T) {
	segs, err := Parse([]byte("HKCCS:3:1+DE1:BIC+urn?:x+@5@a'+:b'HKTAN:4:7:3+4'"))
	if err != nil {
		t.Fatal(err)
	}
	if len(segs) != 2 || segs[0].Get(0, 1) != "BIC" || segs[0].Get(1, 0) != "urn:x" || segs[0].Get(2, 0) != "a'+:b" {
		t.Fatalf("unerwartet: %+v", segs[0])
	}
	if segs[1].Ref != 3 || segs[1].Get(9, 9) != "" {
		t.Fatalf("unerwartet: %+v", segs[1])
	}
}

func TestParseRejectsBrokenInput(t *testing.T) {
	for _, in := range []string{"", "HKEND:1:1", "X'", "A:b:1'", "A:1:1+@99@x'", "A:1:1+@-1@x'", "A:1:1+@x", "A:1:1+?"} {
		if _, err := Parse([]byte(in)); err == nil {
			t.Errorf("%q: Fehler erwartet", in)
		}
	}
}

func TestRoundTrip(t *testing.T) {
	const text = "Bäcker: 1+1? 'ja' @home"
	enc := Out{Type: "HIXXX", Version: 2, Ref: 3, Groups: []string{G(T(text), "", B([]byte("'+:"))), "", ""}}.Encode(7)
	segs, err := Parse([]byte(enc))
	if err != nil {
		t.Fatal(err)
	}
	if segs[0].Text(0, 0) != text || segs[0].Get(0, 2) != "'+:" || len(segs[0].Groups) != 1 {
		t.Fatalf("unerwartet: %q -> %+v", enc, segs[0])
	}
}

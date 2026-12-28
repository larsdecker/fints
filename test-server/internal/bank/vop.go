package bank

import (
	"fmt"
	"reflect"
	"strings"

	"github.com/larsdecker/fints/test-server/internal/wire"
)

const pain002 = "urn:iso:std:iso:20022:tech:xsd:pain.002.001.10"

// Unbegrenzte Anzahl, Aufklärungstext strukturiert, vollständige Lieferung, keine Sammler, keine Anzahl Einträge.
var vopParams = "0:J:V:N:N:" + wire.T(pain002) + ":HKCCS"

const vopNotice = "Der Name stimmt nicht mit dem Kontoinhaber überein.<br>Wenn Sie den Auftrag trotzdem freigeben, <b>haftet die Bank nicht</b>."

// vopCheck ist eine laufende oder abgeschlossene Prüfung.
type vopCheck struct {
	id, pollID string
	order      *wire.Segment
	polls      int  // noch ausstehende Abfragen
	held       bool // die Bank führt den Auftrag aus, sobald HKVPA kommt
	done       bool
}

func isVop(typ string) bool { return typ == "HKVPP" || typ == "HKVPA" }

func (s *Scenario) offers(typ string) bool {
	return !contains(s.Disable, typ) && (s.Vop != nil || !isVop(typ))
}

// handleVop bearbeitet Nachrichten mit Namensabgleich. Liefert false, wenn die Nachricht normal weiterläuft.
func (b *Bank) handleVop(q *request, r *reply, d *dialog, tan *wire.Segment) bool {
	if d.scenario.Vop == nil {
		return false
	}
	vpp, vpa, order := q.find("HKVPP"), q.find("HKVPA"), q.find("HKCCS")
	switch {
	case vpp != nil && order != nil:
		b.startVop(q, r, d, vpp, order, tan)
	case vpp != nil:
		b.pollVop(r, d, vpp)
	case vpa != nil:
		b.confirmVop(q, r, d, vpa, order, tan)
	case order != nil:
		r.add(order.No, "9076", "Namensabgleich erforderlich")
	default:
		return false
	}
	return true
}

func (b *Bank) startVop(q *request, r *reply, d *dialog, vpp, order, tan *wire.Segment) {
	if tan == nil {
		r.global = scaMissing
		delete(b.dialogs, d.id)
		return
	}
	if vpp.Get(0, 0) != pain002 {
		r.add(vpp.No, "9210", "Payment Status Report wird nicht unterstützt")
		return
	}
	if _, bad := checkTransfer(b, d, order); bad != nil {
		r.add(order.No, bad.code, bad.text)
		return
	}
	d.vop = &vopCheck{id: "VOP+" + randomID(8), pollID: "POLL'" + randomID(4), order: order, polls: d.scenario.Vop.Polls}
	if d.vop.polls > 0 {
		r.add(tan.No, "3945", "Freigabe ohne VOP-Bestätigung nicht möglich")
		b.pendingVop(r, d, vpp)
		return
	}
	code := b.reportVop(r, d, vpp)
	if code != "RCVC" || d.scenario.Vop.Resubmit {
		r.add(tan.No, "3945", "Freigabe kann nicht erteilt werden")
		return
	}
	if !d.scenario.Vop.ConfirmMatch {
		r.add(vpp.No, "3091", "VOP-Ausführungsauftrag nicht benötigt")
		d.vop.done = true
		b.submit(q, r, d, order, tan)
		return
	}
	if !d.scenario.needsTan("HKCCS") {
		r.add(tan.No, "3076", "Keine starke Authentifizierung erforderlich")
		d.vop.held = true
		return
	}
	d.vop.done = true
	before := len(b.challenges)
	b.submit(q, r, d, order, tan)
	if len(b.challenges) > before {
		b.challenges[len(b.challenges)-1].vopID = d.vop.id
	}
}

func (b *Bank) pendingVop(r *reply, d *dialog, vpp *wire.Segment) {
	r.add(vpp.No, "3040", "Es liegen weitere Informationen vor", fmt.Sprintf("VOP:%d", d.vop.polls))
	r.data = append(r.data, wire.Out{Type: "HIVPP", Version: 1, Ref: vpp.No, Groups: []string{"", "", wire.B([]byte(d.vop.pollID)), "", "", "", "", "1"}})
}

func (b *Bank) pollVop(r *reply, d *dialog, vpp *wire.Segment) {
	v := d.vop
	if v == nil || v.polls == 0 || vpp.Get(1, 0) != v.pollID || vpp.Get(3, 0) != fmt.Sprintf("VOP:%d", v.polls) {
		r.add(vpp.No, "9210", "Aufsetzpunkt oder Polling-ID unbekannt")
		return
	}
	if v.polls--; v.polls > 0 {
		b.pendingVop(r, d, vpp)
		return
	}
	b.reportVop(r, d, vpp)
}

// confirmVop nimmt den Auftrag mit HKVPA erneut an oder führt den zurückgehaltenen aus.
func (b *Bank) confirmVop(q *request, r *reply, d *dialog, vpa, order, tan *wire.Segment) {
	v := d.vop
	switch {
	case v == nil || v.polls > 0 || vpa.Get(0, 0) != v.id:
		r.add(vpa.No, "9010", "VOP-ID unbekannt")
	case v.done:
		r.add(vpa.No, "9210", "Auftrag existiert nicht bzw. wurde bereits ausgeführt")
	case v.held && order == nil:
		v.done = true
		operations["HKCCS"].run(b, r, d, v.order, vpa.No)
	case v.held || order == nil:
		r.add(vpa.No, "9210", "Auftrag kann so nicht ausgeführt werden")
	case !reflect.DeepEqual(order.Groups, v.order.Groups):
		r.add(vpa.No, "9010", "Auftrag weicht vom Ursprungsauftrag ab")
	default:
		v.done = true
		r.add(vpa.No, "0020", "Ausführungsbestätigung nach Namensabgleich erhalten")
		b.submit(q, r, d, order, tan)
	}
}

// compareName vergleicht den Empfänger mit den eigenen Kunden. Der Nachname allein genügt für RVMC.
func (b *Bank) compareName(k *booking) (code, name string) {
	for _, u := range b.cfg.Users {
		for _, l := range b.accounts[u.Login] {
			if l.IBAN != k.iban {
				continue
			}
			want, got := strings.Fields(strings.ToLower(u.Name)), strings.Fields(strings.ToLower(k.name))
			switch {
			case reflect.DeepEqual(want, got):
				return "RCVC", ""
			case len(got) > 0 && want[len(want)-1] == got[len(got)-1]:
				return "RVMC", u.Name
			}
			return "RVNM", ""
		}
	}
	return "RVNA", ""
}

func (b *Bank) reportVop(r *reply, d *dialog, vpp *wire.Segment) string {
	k, _ := transferOf(b, d, d.vop.order)
	code, name, reason, notice := "RVNA", "", "", ""
	if k != nil {
		code, name = b.compareName(k)
	}
	if code == "RVNA" {
		reason = "Die Bank des Empfängers antwortet nicht"
	}
	if code == "RCVC" {
		r.add(vpp.No, "0025", "Keine Namensabweichung")
	} else {
		r.add(vpp.No, "3090", "Ergebnis des Namensabgleichs prüfen")
		notice = vopNotice
	}
	groups := []string{wire.B([]byte(d.vop.id)), "", "", "", "", "", wire.T(notice)}
	if d.scenario.Vop.Report {
		group, info := code, ""
		if code != "RCVC" {
			group = "RVCM"
		}
		if name != "" {
			info = "<StsRsnInf><AddtlInf>" + xmlText(name) + "</AddtlInf></StsRsnInf>"
		} else if reason != "" {
			info = "<StsRsnInf><Rsn><Cd>AB11</Cd></Rsn></StsRsnInf>"
		}
		groups[3] = wire.T(pain002)
		groups[4] = wire.B([]byte(`<?xml version="1.0" encoding="UTF-8"?><Document xmlns="` + pain002 + `"><CstmrPmtStsRpt><OrgnlGrpInfAndSts><GrpSts>` + group +
			`</GrpSts></OrgnlGrpInfAndSts><OrgnlPmtInfAndSts><TxInfAndSts><OrgnlEndToEndId>` + xmlText(k.endToEnd) + `</OrgnlEndToEndId><TxSts>` + code +
			`</TxSts>` + info + `</TxInfAndSts></OrgnlPmtInfAndSts></CstmrPmtStsRpt></Document>`))
	} else {
		groups[5] = wire.G(k.iban, "", wire.T(name), "", code, wire.T(reason))
	}
	r.data = append(r.data, wire.Out{Type: "HIVPP", Version: 1, Ref: vpp.No, Groups: groups})
	return code
}

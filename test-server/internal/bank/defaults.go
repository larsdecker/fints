package bank

import "fmt"

const (
	defaultBLZ = "12345678"
	defaultBIC = "TESTDE00XXX"
	foreignBLZ = "87654321"
	foreignBIC = "FAKEDE00XXX"
)

// DefaultConfig liefert die mitgelieferte Testbank. Alle Daten sind erfunden.
func DefaultConfig() *Config {
	push := []string{"push"}
	return &Config{
		Bank: BankInfo{BLZ: defaultBLZ, BIC: defaultBIC, Name: "Testbank Musterstadt"},
		TanMethods: []TanMethod{
			{ID: "push", Kind: KindPush, SecurityFunction: "921", Name: "pushTAN-App", MaxPolls: 300, FirstPollSecond: 1, NextPollSecond: 1},
			{ID: "tan", Kind: KindTan, SecurityFunction: "920", Name: "smsTAN"},
			{ID: "photo", Kind: KindPhoto, SecurityFunction: "922", Name: "photoTAN"},
		},
		Users: []*User{
			{Login: "max", PIN: "12345", TAN: "123456", Name: "Max Mustermann", Device: "Handy von Max", Accounts: maxAccounts()},
			{Login: "erika", PIN: "54321", TAN: "654321", Name: "Erika Musterfrau", Device: "Handy von Erika", Accounts: erikaAccounts()},
		},
		Scenario: "push-login",
		Scenarios: []*Scenario{
			{ID: "ohne-tan", Title: "Ohne TAN", Description: "Login und alle Aufträge laufen ohne Freigabe durch.", TanMethods: push},
			{ID: "push-login", Title: "Push beim Login", Description: "Der Login wartet, bis der Kunde die Push-Nachricht in der App bestätigt. Du entscheidest von Hand.",
				TanMethods: push, TanFor: []string{"login"}, Push: Push{Mode: PushManual, ExpireSeconds: 300}},
			{ID: "push-login-auto", Title: "Push beim Login, automatisch bestätigt", Description: "Wie „Push beim Login“, die App bestätigt nach 3 Sekunden selbst. Gut für automatische Tests.",
				TanMethods: push, TanFor: []string{"login"}, Push: Push{Mode: PushApprove, AfterSeconds: 3}},
			{ID: "push-abgelehnt", Title: "Push wird abgelehnt", Description: "Der Kunde lehnt den Login nach 2 Sekunden in der App ab.",
				TanMethods: push, TanFor: []string{"login"}, Push: Push{Mode: PushReject, AfterSeconds: 2}},
			{ID: "push-timeout", Title: "Push läuft ab", Description: "Niemand reagiert. Nach 5 Sekunden verfällt die Freigabe.",
				TanMethods: push, TanFor: []string{"login"}, Push: Push{Mode: PushManual, ExpireSeconds: 5}},
			{ID: "push-ueberweisung", Title: "Push bei Zahlungen", Description: "Login ist frei, Überweisungen und Lastschriften brauchen eine Freigabe von Hand.",
				TanMethods: push, TanFor: []string{"HKCCS", "HKDSE"}, Push: Push{Mode: PushManual, ExpireSeconds: 300}},
			{ID: "push-ueberweisung-auto", Title: "Push bei Zahlungen, automatisch bestätigt", Description: "Wie „Push bei Zahlungen“, die App bestätigt nach 2 Sekunden selbst.",
				TanMethods: push, TanFor: []string{"HKCCS", "HKDSE"}, Push: Push{Mode: PushApprove, AfterSeconds: 2}},
			{ID: "push-alles", Title: "Push für Login, Umsätze und Zahlungen", Description: "Jeder Schritt braucht eine eigene Freigabe von Hand.",
				TanMethods: push, TanFor: []string{"login", "HKKAZ", "HKCAZ", "HKCCS", "HKDSE"}, Push: Push{Mode: PushManual, ExpireSeconds: 300}},
			{ID: "push-mit-0030", Title: "Push mit Code 0030", Description: "Die Bank meldet zusätzlich zu 3955 noch 0030, das eigentlich zur TAN-Eingabe gehört. Bestätigt nach 2 Sekunden.",
				TanMethods: push, TanFor: []string{"login"}, Push: Push{Mode: PushApprove, AfterSeconds: 2, Codes: []string{"0030", "3955"}}},
			{ID: "tan-login", Title: "TAN-Eingabe beim Login", Description: "Klassisch: Der Kunde bekommt eine TAN und tippt sie im Programm ein.",
				TanMethods: []string{"tan"}, TanFor: []string{"login"}, Push: Push{ExpireSeconds: 300}},
			{ID: "tan-ueberweisung", Title: "TAN-Eingabe bei Zahlungen", Description: "Login ist frei, Zahlungen brauchen eine eingetippte TAN.",
				TanMethods: []string{"tan"}, TanFor: []string{"HKCCS", "HKDSE"}, Push: Push{ExpireSeconds: 300}},
			{ID: "umsaetze-90-tage", Title: "TAN für alte Umsätze", Description: "Umsätze der letzten 90 Tage sind frei, ältere brauchen eine TAN.",
				TanMethods: []string{"tan"}, TanFor: []string{"HKKAZ", "HKCAZ"}, FreeDays: 90, Push: Push{ExpireSeconds: 300}},
			{ID: "photo-tan", Title: "photoTAN mit Bild", Description: "Zahlungen brauchen eine TAN, die Challenge enthält ein PNG (HITAN Version 6).",
				TanMethods: []string{"photo"}, TanFor: []string{"HKCCS", "HKDSE"}, Hitans: HitansLegacy, Push: Push{ExpireSeconds: 300}},
			{ID: "photo-tan-v7", Title: "photoTAN mit Bild, HITAN 7", Description: "Wie „photoTAN mit Bild“, aber mit HITAN Version 7.",
				TanMethods: []string{"photo"}, TanFor: []string{"HKCCS", "HKDSE"}, Push: Push{ExpireSeconds: 300}},
			{ID: "nur-camt", Title: "Umsätze nur als CAMT", Description: "Die Bank bietet kein MT940 (HKKAZ), nur CAMT (HKCAZ).", TanMethods: push, Disable: []string{"HKKAZ"}},
			{ID: "viele-seiten", Title: "Umsätze auf mehreren Seiten", Description: "Die Bank liefert höchstens 5 Umsätze je Antwort und verlangt einen Aufsetzpunkt (3040).", TanMethods: push, PageSize: 5},
			{ID: "push-umsaetze-seiten", Title: "Push für Umsätze auf mehreren Seiten", Description: "Jede Seite mit höchstens 5 Umsätzen braucht eine eigene Freigabe, die App bestätigt nach 1 Sekunde.",
				TanMethods: push, TanFor: []string{"HKKAZ", "HKCAZ"}, PageSize: 5, Push: Push{Mode: PushApprove, AfterSeconds: 1}},
			{ID: "namensabgleich", Title: "Namensabgleich", Description: "Überweisungen brauchen einen Namensabgleich (VoP) und eine TAN. Bei passendem Namen genügt die TAN.",
				TanMethods: []string{"tan"}, TanFor: []string{"HKCCS", "HKDSE"}, Push: Push{ExpireSeconds: 300}, Vop: &Vop{}},
			{ID: "namensabgleich-hkvpa", Title: "Namensabgleich, Bestätigung mit der TAN", Description: "Wie „Namensabgleich“, aber HKVPA muss auch bei passendem Namen mit der TAN kommen.",
				TanMethods: []string{"tan"}, TanFor: []string{"HKCCS", "HKDSE"}, Push: Push{ExpireSeconds: 300}, Vop: &Vop{ConfirmMatch: true, Report: true}},
			{ID: "namensabgleich-push", Title: "Namensabgleich mit Push und Wartezeit", Description: "Das Ergebnis kommt erst nach zwei Abfragen als pain.002, danach muss der Auftrag erneut kommen. Die App bestätigt nach 2 Sekunden.",
				TanMethods: push, TanFor: []string{"HKCCS", "HKDSE"}, Push: Push{Mode: PushApprove, AfterSeconds: 2}, Vop: &Vop{Polls: 2, Report: true, Resubmit: true}},
			{ID: "namensabgleich-ohne-tan", Title: "Namensabgleich ohne TAN", Description: "Bei passendem Namen führt die Bank die Überweisung nach HKVPA ohne TAN aus.",
				TanMethods: push, Vop: &Vop{ConfirmMatch: true}},
			{ID: "http-500", Title: "Zweimal HTTP 500", Description: "Die ersten beiden Anfragen scheitern mit HTTP 500, danach geht es.", TanMethods: push,
				Faults: []Fault{{On: "*", Times: 2, HTTPStatus: 500}}},
			{ID: "verbindungsabbruch", Title: "Verbindung bricht ab", Description: "Bei der ersten Saldenabfrage kappt die Bank die Verbindung ohne Antwort.", TanMethods: push,
				Faults: []Fault{{On: "HKSAL", Times: 1, Drop: true}}},
			{ID: "langsam", Title: "Langsame Bank", Description: "Jede Antwort dauert 3 Sekunden.", TanMethods: push, Faults: []Fault{{On: "*", DelayMs: 3000}}},
			{ID: "wartung", Title: "Wartungsarbeiten", Description: "Die Bank lehnt jeden Dialog mit einem Fehler ab.", TanMethods: push,
				Faults: []Fault{{On: "HKIDN", Code: "9997", Message: "Zurzeit Wartungsarbeiten", EndDialog: true}}},
			{ID: "gesperrt", Title: "Zugang gesperrt", Description: "Der Online-Banking-Zugang ist gesperrt.", TanMethods: push,
				Faults: []Fault{{On: "HKIDN", Code: "9931", Message: "Teilnehmersperre durchgeführt, Entsperren nur durch Kreditinstitut", EndDialog: true}}},
			{ID: "dialogabbruch", Title: "Dialog bricht beim Saldo ab", Description: "Die Saldenabfrage beendet den Dialog mit einem Fehler.", TanMethods: push,
				Faults: []Fault{{On: "HKSAL", Code: "9800", Message: "Abgebrochen", EndDialog: true}}},
			{ID: "streng", Title: "Streng nach Spezifikation", Description: "HITANS 7 mit 26 Feldern, zwei TAN-Verfahren, HISAL 7 mit IBAN, ein HIRMS je Auftrag, kein HICCS, Prüfung von Nachrichtennummer und Ausführungsdatum. Login per Push, bestätigt nach 2 Sekunden.",
				TanMethods: []string{"push", "tan"}, TanFor: []string{"login"}, Push: Push{Mode: PushApprove, AfterSeconds: 2},
				HirmsPerSegment: true, StrictMessageNumbers: true, OmitHICCS: true, CheckExecutionDate: true, Versions: map[string][]int{"HKSAL": {7}, "HKKAZ": {7}}},
		},
	}
}

func account(number string, typ int, product string, balance, limit float64) *Account {
	return &Account{IBAN: makeIBAN(defaultBLZ, number), BIC: defaultBIC, Number: number, Type: typ, Product: product,
		Currency: "EUR", Balance: balance, CreditLimit: limit}
}

func partner(n int) string { return makeIBAN(foreignBLZ, fmt.Sprintf("%010d", n)) }

func maxAccounts() []*Account {
	giro := account("1000000001", 1, "Girokonto", 3482.17, 1000)
	for m := 0; m < 6; m++ {
		d := m * 30
		giro.Transactions = append(giro.Transactions,
			Transaction{d + 1, -54.01, "Bäckerei Müller", partner(101), foreignBIC, "Brötchen und Kuchen", fmt.Sprintf("KASSE-%d", m)},
			Transaction{d + 4, -45.99, "Stadtwerke Musterstadt", partner(102), foreignBIC, "Abschlag Strom", fmt.Sprintf("STROM-%d", m)},
			Transaction{d + 10, -850, "Hausverwaltung Beispiel GmbH", partner(103), foreignBIC, "Miete Wohnung 4B", fmt.Sprintf("MIETE-%d", m)},
			Transaction{d + 12, 2500, "Arbeitgeber Test GmbH", partner(104), foreignBIC, "Gehalt", fmt.Sprintf("GEHALT-%d", m)})
	}
	giro.StandingOrders = []StandingOrder{
		{850, "Hausverwaltung Beispiel GmbH", partner(103), foreignBIC, "Miete Wohnung 4B", 1, 1},
		{25, "Sportverein Musterstadt", partner(105), foreignBIC, "Mitgliedsbeitrag", 15, 3},
	}
	spar := account("1000000002", 10, "Tagesgeld", 12500, 0)
	spar.Transactions = []Transaction{{20, 500, "Max Mustermann", giro.IBAN, defaultBIC, "Sparen", "SPAR-1"}}
	depot := account("1000000003", 30, "Depot", 0, 0)
	depot.Holdings = []Holding{
		{"DE0001234562", "MUSTER AG", 10, 82.5, 70.25},
		{"DE0007654329", "BEISPIEL ETF WELT", 25.5, 101.2, 95},
	}
	return []*Account{giro, spar, depot}
}

func erikaAccounts() []*Account {
	giro := account("2000000001", 1, "Girokonto", 980.5, 500)
	giro.Transactions = []Transaction{
		{2, -19.99, "Streaming Beispiel AG", partner(201), foreignBIC, "Abo", "ABO-1"},
		{8, 1000.49, "Kundin Beispiel", partner(202), foreignBIC, "Rechnung 42", "RE-42"},
	}
	return []*Account{giro}
}

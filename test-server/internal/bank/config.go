package bank

import (
	"encoding/json"
	"fmt"
	"math/big"
	"os"
	"strings"
)

// Config beschreibt die simulierte Bank samt Kunden und Szenarien.
type Config struct {
	Bank       BankInfo    `json:"bank"`
	TanMethods []TanMethod `json:"tanMethods"`
	Users      []*User     `json:"users"`
	Scenarios  []*Scenario `json:"scenarios"`
	// Scenario ist das Szenario, das nach dem Start aktiv ist.
	Scenario string `json:"scenario"`
}

type BankInfo struct {
	BLZ  string `json:"blz"`
	BIC  string `json:"bic"`
	Name string `json:"name"`
}

// Arten von TAN-Verfahren.
const (
	KindPush  = "push"  // decoupled: Freigabe in der App, Client fragt den Status ab
	KindTan   = "tan"   // Kunde tippt eine TAN ein
	KindPhoto = "photo" // wie tan, zusätzlich mit Bild (HHD_UC)
)

type TanMethod struct {
	ID               string `json:"id"`
	Kind             string `json:"kind"`
	SecurityFunction string `json:"securityFunction"`
	Name             string `json:"name"`
	// Wartezeiten und Obergrenze für die Statusabfrage (nur push).
	MaxPolls        int `json:"maxPolls"`
	FirstPollSecond int `json:"firstPollSeconds"`
	NextPollSecond  int `json:"nextPollSeconds"`
}

type User struct {
	Login    string     `json:"login"`
	PIN      string     `json:"pin"`
	TAN      string     `json:"tan"`
	Name     string     `json:"name"`
	Device   string     `json:"device"`
	Accounts []*Account `json:"accounts"`
}

type Account struct {
	IBAN           string          `json:"iban"`
	BIC            string          `json:"bic"`
	Number         string          `json:"number"`
	Type           int             `json:"type"`
	Product        string          `json:"product"`
	Currency       string          `json:"currency"`
	Balance        float64         `json:"balance"`
	CreditLimit    float64         `json:"creditLimit"`
	Transactions   []Transaction   `json:"transactions"`
	StandingOrders []StandingOrder `json:"standingOrders,omitempty"`
	Holdings       []Holding       `json:"holdings,omitempty"`
}

type Transaction struct {
	DaysAgo  int     `json:"daysAgo"`
	Amount   float64 `json:"amount"`
	Name     string  `json:"name"`
	IBAN     string  `json:"iban"`
	BIC      string  `json:"bic"`
	Purpose  string  `json:"purpose"`
	EndToEnd string  `json:"endToEndId"`
}

type StandingOrder struct {
	Amount   float64 `json:"amount"`
	Name     string  `json:"name"`
	IBAN     string  `json:"iban"`
	BIC      string  `json:"bic"`
	Purpose  string  `json:"purpose"`
	Day      int     `json:"day"`
	Interval int     `json:"intervalMonths"`
}

type Holding struct {
	ISIN     string  `json:"isin"`
	Name     string  `json:"name"`
	Pieces   float64 `json:"pieces"`
	Price    float64 `json:"price"`
	BuyPrice float64 `json:"buyPrice"`
}

// Verhalten der simulierten Banking-App.
const (
	PushManual  = "manual"
	PushApprove = "approve"
	PushReject  = "reject"
)

// Push legt fest, wie die simulierte App auf eine Freigabe reagiert.
type Push struct {
	Mode          string `json:"mode"`
	AfterSeconds  int    `json:"afterSeconds,omitempty"`
	ExpireSeconds int    `json:"expireSeconds,omitempty"`
	// Codes sind die Rückmeldecodes der ersten Antwort. Standard laut Spezifikation: 3955.
	// Erlaubt sind 0030, 3955, 3956 und 3957.
	Codes []string `json:"codes,omitempty"`
}

// Fault stört gezielt eine Nachricht, die das Segment On enthält ("*" = jede).
type Fault struct {
	On string `json:"on"`
	// Skip lässt die ersten n passenden Nachrichten durch, Times begrenzt die Anzahl (0 = immer).
	Skip       int    `json:"skip,omitempty"`
	Times      int    `json:"times,omitempty"`
	DelayMs    int    `json:"delayMs,omitempty"`
	HTTPStatus int    `json:"httpStatus,omitempty"`
	Drop       bool   `json:"drop,omitempty"`
	Code       string `json:"code,omitempty"`
	Message    string `json:"message,omitempty"`
	EndDialog  bool   `json:"endDialog,omitempty"`
}

// Layouts des Parametersegments HITANS.
const (
	HitansSpec   = "v7" // Version 7 mit 26 Feldern je Verfahren, Standard
	HitansLegacy = "v6" // Version 6 mit 21 Feldern
)

type Scenario struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description"`
	// TanMethods sind die IDs der angebotenen Verfahren.
	TanMethods []string `json:"tanMethods"`
	// TanFor nennt, was eine Freigabe braucht: "login" oder Segmentnamen wie "HKCCS".
	TanFor []string `json:"tanFor"`
	// FreeDays: Umsätze, die höchstens so alt sind, bleiben trotz TanFor frei (0 = nie).
	FreeDays int  `json:"freeDays,omitempty"`
	Push     Push `json:"push"`
	// Hitans wählt das HITANS-Layout, siehe Konstanten.
	Hitans string `json:"hitans,omitempty"`
	// HirmsPerSegment bestätigt neben HKTAN auch den Auftrag selbst mit einem eigenen HIRMS.
	HirmsPerSegment bool `json:"hirmsPerSegment,omitempty"`
	// StrictMessageNumbers bricht den Dialog bei falscher Nachrichtennummer ab.
	StrictMessageNumbers bool `json:"strictMessageNumbers,omitempty"`
	// Versions überschreibt die angebotenen Segmentversionen, z.B. {"HKSAL":[7]}.
	Versions map[string][]int `json:"versions,omitempty"`
	// Disable nimmt Geschäftsvorfälle aus dem Angebot der Bank.
	Disable  []string `json:"disable,omitempty"`
	PageSize int      `json:"pageSize,omitempty"`
	// OmitHICCS lässt HICCS nach HKCCS weg. Die Spezifikation kennt HICCS nicht,
	// fints-lib liest daraus aber die taskId.
	OmitHICCS bool `json:"omitHiccs,omitempty"`
	// CheckExecutionDate lehnt HKCCS ab, wenn das Datum nicht 1999-01-01 ist.
	CheckExecutionDate bool `json:"checkExecutionDate,omitempty"`
	// Vop schaltet den Namensabgleich (HKVPP/HKVPA) für Überweisungen ein.
	Vop    *Vop    `json:"vop,omitempty"`
	Faults []Fault `json:"faults,omitempty"`
}

// Vop beschreibt den Namensabgleich. Verglichen wird mit den Namen der eigenen Kunden, für fremde
// IBANs ist die Prüfung nicht möglich (RVNA).
type Vop struct {
	// Polls: so oft muss der Client nachfragen, bis das Ergebnis vorliegt (3040).
	Polls int `json:"polls,omitempty"`
	// Report liefert das Ergebnis als pain.002 statt in der Elementgruppe für Einzelaufträge.
	Report bool `json:"report,omitempty"`
	// ConfirmMatch verlangt HKVPA auch bei passendem Namen (kein 3091).
	ConfirmMatch bool `json:"confirmMatch,omitempty"`
	// Resubmit verlangt den Auftrag auch bei passendem Namen erneut (3945).
	Resubmit bool `json:"resubmit,omitempty"`
}

func (s *Scenario) needsTan(what string) bool { return contains(s.TanFor, what) }

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

// LoadConfig liest eine JSON-Datei. Fehlende Abschnitte kommen aus der Vorgabe,
// eigene Szenarien ergänzen oder ersetzen (gleiche id) die mitgelieferten.
func LoadConfig(path string) (*Config, error) {
	cfg := DefaultConfig()
	if path == "" {
		return cfg, cfg.validate()
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var own Config
	dec := json.NewDecoder(f)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&own); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if own.Bank != (BankInfo{}) {
		cfg.Bank = own.Bank
	}
	if own.TanMethods != nil {
		cfg.TanMethods = own.TanMethods
	}
	if own.Users != nil {
		cfg.Users = own.Users
	}
	if own.Scenario != "" {
		cfg.Scenario = own.Scenario
	}
	for _, s := range own.Scenarios {
		if old := cfg.scenario(s.ID); old != nil {
			*old = *s
		} else {
			cfg.Scenarios = append(cfg.Scenarios, s)
		}
	}
	return cfg, cfg.validate()
}

func (c *Config) scenario(id string) *Scenario {
	for _, s := range c.Scenarios {
		if s.ID == id {
			return s
		}
	}
	return nil
}

func (c *Config) method(id string) *TanMethod {
	for i := range c.TanMethods {
		if c.TanMethods[i].ID == id {
			return &c.TanMethods[i]
		}
	}
	return nil
}

func (c *Config) validate() error {
	if len(c.Users) == 0 {
		return fmt.Errorf("keine Benutzer konfiguriert")
	}
	for _, m := range c.TanMethods {
		if m.Kind != KindPush && m.Kind != KindTan && m.Kind != KindPhoto {
			return fmt.Errorf("TAN-Verfahren %q: unbekannte Art %q", m.ID, m.Kind)
		}
	}
	for _, s := range c.Scenarios {
		if s.ID == "" || strings.ContainsAny(s.ID, "/? ") {
			return fmt.Errorf("ungültige Szenario-ID %q", s.ID)
		}
		if len(s.TanMethods) == 0 {
			return fmt.Errorf("Szenario %q: tanMethods fehlt", s.ID)
		}
		for _, id := range s.TanMethods {
			if c.method(id) == nil {
				return fmt.Errorf("Szenario %q: unbekanntes TAN-Verfahren %q", s.ID, id)
			}
		}
		switch s.Push.Mode {
		case "":
			s.Push.Mode = PushManual
		case PushManual, PushApprove, PushReject:
		default:
			return fmt.Errorf("Szenario %q: unbekannter push.mode %q", s.ID, s.Push.Mode)
		}
		for _, code := range s.Push.Codes {
			if scaTexts[code] == "" {
				return fmt.Errorf("Szenario %q: push.codes kennt %q nicht", s.ID, code)
			}
		}
		for typ, vs := range s.Versions {
			op, ok := operations[typ]
			if !ok {
				return fmt.Errorf("Szenario %q: versions kennt %q nicht", s.ID, typ)
			}
			for _, v := range vs {
				if !containsInt(op.supported, v) {
					return fmt.Errorf("Szenario %q: %s Version %d wird nicht unterstützt", s.ID, typ, v)
				}
			}
		}
		switch s.Hitans {
		case "":
			s.Hitans = HitansSpec
		case HitansSpec, HitansLegacy:
		default:
			return fmt.Errorf("Szenario %q: unbekanntes hitans %q", s.ID, s.Hitans)
		}
		if s.PageSize < 0 {
			return fmt.Errorf("Szenario %q: pageSize darf nicht negativ sein", s.ID)
		}
	}
	if c.scenario(c.Scenario) == nil {
		return fmt.Errorf("unbekanntes Szenario %q", c.Scenario)
	}
	return nil
}

// makeIBAN berechnet eine deutsche IBAN mit gültiger Prüfziffer.
func makeIBAN(blz, number string) string {
	n, _ := new(big.Int).SetString(blz+number+"131400", 10)
	check := 98 - new(big.Int).Mod(n, big.NewInt(97)).Int64()
	return fmt.Sprintf("DE%02d%s%s", check, blz, number)
}

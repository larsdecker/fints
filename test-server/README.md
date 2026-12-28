# FinTS-Testserver

Simuliert die Bankseite von FinTS 3.0 (PIN/TAN), als Gegenstück zu `fints-lib`. Damit lässt sich ein Client ohne echte
Bank testen, auch Abläufe wie „der Kunde muss den Login erst in der Banking-App bestätigen“.

Ein einzelnes Go-Programm ohne weitere Abhängigkeiten. Alle Daten sind erfunden, alles liegt nur im Speicher.

## Starten

```bash
cd test-server && go run .
```

Danach:

- **Oberfläche:** <http://127.0.0.1:8700/> zeigt das Handy des Kunden, die Szenarien, die Konten und alle Nachrichten im Klartext (PIN und TAN geschwärzt).
- **FinTS-URL für den Client:** `http://127.0.0.1:8700/fints`

| Benutzer | PIN     | TAN      |
| -------- | ------- | -------- |
| `max`    | `12345` | `123456` |
| `erika`  | `54321` | `654321` |

BLZ: `12345678`

## Push beim Login ausprobieren

```typescript
const client = new PinTanClient({
    url: "http://127.0.0.1:8700/fints/push-login",
    blz: "12345678",
    name: "max",
    pin: "12345",
});

try {
    await client.accounts();
} catch (error) {
    if (!(error instanceof TanRequiredError) || !error.isDecoupledTan()) throw error;
    // Jetzt liegt die Push-Nachricht auf dem simulierten Handy. In der Oberfläche "Bestätigen" klicken.
    await client.handleDecoupledTanChallenge(error, (status) => console.log(status.state));
    console.log(await client.accounts(error.dialog));
}
```

## Szenarien

`go run . -list` zeigt alle. Es gibt zwei Wege, eines zu wählen:

- **In der URL:** `/fints/<szenario>`. Empfohlen für automatische Tests, weil sie sich so nicht gegenseitig stören.
- **Global:** `/fints` nutzt das Szenario, das in der Oberfläche oder mit `-scenario` gewählt ist.

| Szenario                                      | Ablauf                                                      |
| --------------------------------------------- | ----------------------------------------------------------- |
| `ohne-tan`                                    | alles ohne Freigabe                                         |
| `push-login`                                  | Login wartet auf Bestätigung von Hand (Standard)            |
| `push-login-auto`                             | Login, App bestätigt nach 3 s                               |
| `push-abgelehnt`, `push-timeout`              | Kunde lehnt ab, Freigabe verfällt nach 5 s                  |
| `push-ueberweisung`, `push-ueberweisung-auto` | nur Zahlungen brauchen eine Freigabe                        |
| `push-alles`                                  | Login, Umsätze und Zahlungen einzeln freigeben              |
| `push-mit-0030`                               | Bank sendet zusätzlich 0030                                 |
| `tan-login`, `tan-ueberweisung`               | TAN eintippen                                               |
| `umsaetze-90-tage`                            | nur ältere Umsätze brauchen eine TAN                        |
| `photo-tan`, `photo-tan-v7`                   | TAN mit Bild, HITAN 6 oder 7                                |
| `push-umsaetze-seiten`                        | jede Seite der Umsätze einzeln in der App freigeben         |
| `nur-camt`, `viele-seiten`                    | CAMT statt MT940, Umsätze mit Aufsetzpunkt                  |
| `namensabgleich`, `namensabgleich-hkvpa`      | Namensabgleich mit TAN, HKVPA nur bei Abweichung oder immer |
| `namensabgleich-push`                         | Ergebnis erst nach zwei Abfragen, Auftrag erneut, Push      |
| `namensabgleich-ohne-tan`                     | passender Name wird nach HKVPA ohne TAN ausgeführt          |
| `http-500`, `verbindungsabbruch`, `langsam`   | technische Störungen                                        |
| `wartung`, `gesperrt`, `dialogabbruch`        | fachliche Fehler                                            |
| `streng`                                      | genau nach Spezifikation, siehe unten                       |

Drei falsche PINs sperren den Benutzer in jedem Szenario. „Zurücksetzen“ hebt das auf.

## Fernsteuern in Tests

| Aufruf                              | Wirkung                                                                |
| ----------------------------------- | ---------------------------------------------------------------------- |
| `GET /api/state`                    | Szenarien, Freigaben, Konten, Sperren                                  |
| `POST /api/challenges/<id>/approve` | Push bestätigen (`reject` lehnt ab), `all` statt ID meint alle offenen |
| `PUT /api/scenario/<id>`            | globales Szenario wählen                                               |
| `GET /api/messages?after=<id>`      | Nachrichtenprotokoll mit Hinweisen                                     |
| `POST /api/reset`                   | alles auf Anfang                                                       |

Die ID einer Freigabe ist `error.transactionReference` im Client.

## Eigene Szenarien

`-config datei.json` ergänzt die Vorgabe. `go run . -print-config` gibt alle Felder als Vorlage aus. Eigene `users`,
`tanMethods` oder `bank` ersetzen den jeweiligen Abschnitt, `scenarios` werden ergänzt.

```json
{
    "scenario": "traege-app",
    "scenarios": [
        {
            "id": "traege-app",
            "title": "Träge App",
            "description": "Login wird nach 30 Sekunden bestätigt, der Saldo scheitert beim ersten Mal.",
            "tanMethods": ["push"],
            "tanFor": ["login", "HKCCS"],
            "push": { "mode": "approve", "afterSeconds": 30, "expireSeconds": 120 },
            "faults": [{ "on": "HKSAL", "times": 1, "code": "9010", "message": "Verarbeitung nicht möglich" }]
        }
    ]
}
```

## Umfang und Abweichungen von der Spezifikation

Unterstützt: Synchronisierung, Dialog, `HKTAN` 6/7 (Prozess 4, 2, S), `HKSPA`, `HKSAL`, `HKKAZ`, `HKCAZ`, `HKCDB`, `HKWPD`,
`HKCCS`, `HKDSE`, `HKTAB`, Namensabgleich (`HKVPP`, `HKVPA`). Nicht enthalten: FinTS 4.1, HBCI mit Schlüsseln, Opt-out vom
Namensabgleich (`HKVOO`), Mehrfach-TAN.

Der Namensabgleich ist nur in Szenarien mit `vop` aktiv. Verglichen wird mit den Namen der eigenen Kunden: gleicher Name
passt, nur gleicher Nachname passt teilweise, eine fremde IBAN ist nicht prüfbar.

BPD und UPD schickt der Server nur mit, wenn die Versionen in `HKVVB` veraltet sind oder synchronisiert wird.

Grundlage sind die Dokumente von <https://www.fints.org/de/spezifikation>. Bewusste Abweichungen, die das Szenario
`streng` nicht hat:

- Nach `HKCCS` kommt ein `HICCS` mit Auftragsnummer, aus dem `fints-lib` die `taskId` liest. Die Spezifikation sieht keins vor.
- Falsche Nachrichtennummern werden angenommen, mit Hinweis im Protokoll.
- Ein anderes Ausführungsdatum als 1999-01-01 wird bei `HKCCS` angenommen.

Für eine in der App abgelehnte Freigabe nennt die Spezifikation keinen eigenen Code, der Server sendet 9210.

## Tests

```bash
go test ./...
```

Die Ende-zu-Ende-Tests lassen den echten `PinTanClient` gegen den Server laufen. Vorher einmal `yarn install` im
Hauptordner, dann:

```bash
(cd ../packages/fints && npx tsc -p tsconfig-build.json) && go build -o fints-testserver . && node --test e2e/scenarios.test.mjs
```

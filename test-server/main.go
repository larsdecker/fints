// fints-testserver simuliert die Bankseite von FinTS 3.0 mit PIN/TAN.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"time"

	"github.com/larsdecker/fints/test-server/internal/bank"
	"github.com/larsdecker/fints/test-server/internal/web"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8700", "Adresse, auf der der Server lauscht")
	config := flag.String("config", "", "JSON-Datei mit eigener Bank, Kunden oder Szenarien")
	scenario := flag.String("scenario", "", "Szenario beim Start")
	list := flag.Bool("list", false, "Szenarien auflisten und beenden")
	dump := flag.Bool("print-config", false, "Konfiguration als JSON ausgeben und beenden")
	flag.Parse()

	cfg, err := bank.LoadConfig(*config)
	if err != nil {
		log.Fatalf("Konfiguration: %v", err)
	}
	if *list {
		for _, s := range cfg.Scenarios {
			fmt.Printf("%-24s %s\n", s.ID, s.Description)
		}
		return
	}
	if *dump {
		enc := json.NewEncoder(os.Stdout)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		if err := enc.Encode(cfg); err != nil {
			log.Fatal(err)
		}
		return
	}
	b := bank.New(cfg)
	if *scenario != "" {
		if err := b.SetScenario(*scenario); err != nil {
			log.Fatalf("Szenario %q: %v (siehe -list)", *scenario, err)
		}
	}
	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatal(err)
	}
	fmt.Printf("FinTS-Testserver für %s, BLZ %s\n", cfg.Bank.Name, cfg.Bank.BLZ)
	fmt.Printf("  Oberfläche: http://%s/\n", ln.Addr())
	fmt.Printf("  FinTS-URL:  http://%s/fints  (festes Szenario: /fints/<szenario>)\n", ln.Addr())
	srv := &http.Server{Handler: web.Handler(b), ReadHeaderTimeout: 10 * time.Second}
	if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

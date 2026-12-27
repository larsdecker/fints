// Package web stellt den FinTS-Endpunkt, die Steuer-API und die Weboberfläche bereit.
package web

import (
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/larsdecker/fints/test-server/internal/bank"
)

//go:embed index.html
var indexHTML []byte

const maxBody = 4 << 20

// Handler verbindet alle Routen mit der Bank.
func Handler(b *bank.Bank) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(indexHTML)
	})
	mux.HandleFunc("POST /{$}", fints(b))
	mux.HandleFunc("POST /fints", fints(b))
	mux.HandleFunc("POST /fints/{scenario}", fints(b))

	mux.HandleFunc("GET /api/state", func(w http.ResponseWriter, _ *http.Request) { reply(w, b.Snapshot()) })
	mux.HandleFunc("GET /api/messages", func(w http.ResponseWriter, r *http.Request) {
		after, _ := strconv.Atoi(r.URL.Query().Get("after"))
		reply(w, b.Log(after))
	})
	mux.HandleFunc("POST /api/reset", func(w http.ResponseWriter, _ *http.Request) {
		b.Reset()
		reply(w, b.Snapshot())
	})
	mux.HandleFunc("PUT /api/scenario/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := b.SetScenario(r.PathValue("id")); err != nil {
			fail(w, err)
			return
		}
		reply(w, b.Snapshot())
	})
	decide := func(approve bool) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			n, err := b.Decide(r.PathValue("id"), approve)
			if err != nil {
				fail(w, err)
				return
			}
			reply(w, map[string]int{"decided": n})
		}
	}
	mux.HandleFunc("POST /api/challenges/{id}/approve", decide(true))
	mux.HandleFunc("POST /api/challenges/{id}/reject", decide(false))
	mux.HandleFunc("GET /api/challenges/{id}/image.png", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		w.Write(bank.PhotoPNG(r.PathValue("id")))
	})
	return sameOrigin(mux)
}

// sameOrigin verhindert, dass fremde Webseiten die Steuer-API im Browser bedienen.
func sameOrigin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if strings.HasPrefix(r.URL.Path, "/api/") && origin != "" && origin != "http://"+r.Host && origin != "https://"+r.Host {
			http.Error(w, "fremder Ursprung", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func fints(b *bank.Bank) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		scenario := r.PathValue("scenario")
		if scenario != "" && !b.HasScenario(scenario) {
			http.Error(w, "unbekanntes Szenario "+scenario, http.StatusNotFound)
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBody))
		if err != nil {
			http.Error(w, "Nachricht nicht lesbar", http.StatusBadRequest)
			return
		}
		raw, err := base64.StdEncoding.DecodeString(strings.Join(strings.Fields(string(body)), ""))
		if err != nil {
			http.Error(w, "Nachricht ist kein Base64", http.StatusBadRequest)
			return
		}
		res := b.Handle(scenario, raw)
		if res.Delay > 0 {
			select {
			case <-time.After(res.Delay):
			case <-r.Context().Done():
				return
			}
		}
		if res.Drop {
			panic(http.ErrAbortHandler) // trennt die Verbindung ohne Antwort
		}
		if res.HTTPStatus != 0 {
			http.Error(w, http.StatusText(res.HTTPStatus), res.HTTPStatus)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=ISO-8859-1")
		io.WriteString(w, base64.StdEncoding.EncodeToString(res.Body))
	}
}

func reply(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	if errors.Is(err, bank.ErrNotFound) {
		status = http.StatusNotFound
	}
	http.Error(w, err.Error(), status)
}

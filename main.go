// Command mhwilds-loadout serves a local loadout optimizer for Monster Hunter Wilds.
package main

import (
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sync"

	"mhwilds-loadout/internal/game"
	"mhwilds-loadout/internal/solver"
)

//go:embed web
var webFS embed.FS

func main() {
	addr := flag.String("addr", "127.0.0.1:8377", "listen address")
	dataDir := flag.String("data", "data", "data directory")
	flag.Parse()

	srv := &server{userPath: filepath.Join(*dataDir, "user.json"), searching: make(chan struct{}, 1)}
	mux := http.NewServeMux()
	for _, loc := range game.Locales {
		d, err := game.Load(filepath.Join(*dataDir, "mhdb"), loc)
		if err != nil {
			log.Fatal(err)
		}
		b, err := json.Marshal(d)
		if err != nil {
			log.Fatal(err)
		}
		// Results identify items by ID and the UI names them, so any locale serves.
		srv.data = d
		mux.HandleFunc("GET /data-"+loc+".json", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write(b)
		})
	}
	static, _ := fs.Sub(webFS, "web")
	mux.Handle("GET /", http.FileServerFS(static))
	mux.HandleFunc("POST /api/search", srv.handleSearch)
	mux.HandleFunc("GET /api/user", srv.handleGetUser)
	mux.HandleFunc("PUT /api/user", srv.handlePutUser)

	fmt.Printf("MH Wilds loadout optimizer: http://%s\n", *addr)
	log.Fatal(http.ListenAndServe(*addr, mux))
}

type server struct {
	data     *game.Data
	userPath string
	userMu   sync.Mutex
	// searching admits one search at a time; each already uses every CPU core.
	searching chan struct{}
}

const (
	maxSearchBody = 4 << 20
	maxUserBody   = 16 << 20
)

// handleSearch streams newline-delimited JSON: progress events, then the result.
func (s *server) handleSearch(w http.ResponseWriter, r *http.Request) {
	var req solver.Request
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxSearchBody)).Decode(&req); err != nil {
		http.Error(w, err.Error(), bodyErrorStatus(err))
		return
	}
	select {
	case s.searching <- struct{}{}:
		defer func() { <-s.searching }()
	case <-r.Context().Done():
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	flusher, _ := w.(http.Flusher)
	var mu sync.Mutex
	send := func(v any) {
		mu.Lock()
		defer mu.Unlock()
		b, _ := json.Marshal(v)
		w.Write(append(b, '\n'))
		if flusher != nil {
			flusher.Flush()
		}
	}
	res := solver.Solve(r.Context(), s.data, &req, func(done, total int) {
		send(map[string]any{"type": "progress", "done": done, "total": total})
	})
	send(map[string]any{"type": "result", "result": res})
}

func (s *server) handleGetUser(w http.ResponseWriter, r *http.Request) {
	s.userMu.Lock()
	defer s.userMu.Unlock()
	b, err := os.ReadFile(s.userPath)
	if errors.Is(err, os.ErrNotExist) {
		b = []byte("{}")
	} else if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(b)
}

func (s *server) handlePutUser(w http.ResponseWriter, r *http.Request) {
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxUserBody))
	if err != nil {
		http.Error(w, err.Error(), bodyErrorStatus(err))
		return
	}
	if !json.Valid(b) {
		http.Error(w, "invalid JSON", http.StatusBadRequest)
		return
	}
	s.userMu.Lock()
	defer s.userMu.Unlock()
	tmp := s.userPath + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if err := os.Rename(tmp, s.userPath); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func bodyErrorStatus(err error) int {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return http.StatusRequestEntityTooLarge
	}
	return http.StatusBadRequest
}

// Command site builds the static web site, which runs the solver in the
// browser via WebAssembly, into a directory ready for GitHub Pages.
package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"mhwilds-loadout/internal/game"
)

// Placeholders replaced in text assets: a content hash, so browsers fetch
// fresh copies after each deploy; the GitHub repository for the source link;
// and the data locales, for the service worker to cache.
const (
	buildPlaceholder   = "__BUILD__"
	repoPlaceholder    = "__REPO__"
	localesPlaceholder = "__LOCALES__"
)

func main() {
	out := flag.String("out", "dist", "output directory")
	dataDir := flag.String("data", "data/mhdb", "game data directory")
	webDir := flag.String("web", "web", "front-end source directory")
	repo := flag.String("repo", os.Getenv("GITHUB_REPOSITORY"), "GitHub repository (owner/name) for the source link; set automatically in GitHub Actions")
	flag.Parse()

	files := map[string][]byte{}

	for _, loc := range game.Locales {
		d, err := game.Load(*dataDir, loc)
		check(err)
		files["data-"+loc+".json"], err = json.Marshal(d)
		check(err)
	}

	wasm, err := buildWasm()
	check(err)
	files["solver.wasm.gz"], err = gzipBytes(wasm)
	check(err)

	goroot, err := exec.Command("go", "env", "GOROOT").Output()
	check(err)
	files["wasm_exec.js"], err = os.ReadFile(filepath.Join(strings.TrimSpace(string(goroot)), "lib", "wasm", "wasm_exec.js"))
	check(err)

	entries, err := os.ReadDir(*webDir)
	check(err)
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		files[e.Name()], err = os.ReadFile(filepath.Join(*webDir, e.Name()))
		check(err)
	}

	h := sha256.New()
	for _, name := range sortedKeys(files) {
		h.Write([]byte(name))
		h.Write(files[name])
	}
	build := hex.EncodeToString(h.Sum(nil))[:10]

	check(os.RemoveAll(*out))
	check(os.MkdirAll(*out, 0o755))
	for name, b := range files {
		if ext := filepath.Ext(name); ext == ".html" || ext == ".js" || ext == ".css" {
			b = bytes.ReplaceAll(b, []byte(buildPlaceholder), []byte(build))
			b = bytes.ReplaceAll(b, []byte(repoPlaceholder), []byte(*repo))
			b = bytes.ReplaceAll(b, []byte(localesPlaceholder), []byte(strings.Join(game.Locales, ",")))
		}
		check(os.WriteFile(filepath.Join(*out, name), b, 0o644))
	}
	// GitHub Pages would otherwise run the files through Jekyll.
	check(os.WriteFile(filepath.Join(*out, ".nojekyll"), nil, 0o644))

	for _, name := range sortedKeys(files) {
		fmt.Printf("%-16s %8d bytes\n", name, len(files[name]))
	}
}

func buildWasm() ([]byte, error) {
	tmp, err := os.MkdirTemp("", "site")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmp)
	path := filepath.Join(tmp, "solver.wasm")
	cmd := exec.Command("go", "build", "-tags", "solveronly", "-trimpath", "-ldflags=-s -w", "-o", path, "./cmd/wasm")
	cmd.Env = append(os.Environ(), "GOOS=js", "GOARCH=wasm")
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("building wasm: %w", err)
	}
	return os.ReadFile(path)
}

func gzipBytes(b []byte) ([]byte, error) {
	var buf bytes.Buffer
	w, err := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	if err != nil {
		return nil, err
	}
	if _, err := w.Write(b); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func sortedKeys(m map[string][]byte) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "site:", err)
		os.Exit(1)
	}
}

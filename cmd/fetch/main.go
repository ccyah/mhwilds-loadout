// Command fetch downloads game data from the Monster Hunter DB API (wilds.mhdb.io)
// into data/mhdb, one file per locale and endpoint.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"mhwilds-loadout/internal/game"
)

const baseURL = "https://wilds.mhdb.io"

var endpoints = []struct {
	path, projection string
}{
	{"skills", ""},
	{"armor", `{"crafting":false}`},
	{"decorations", ""},
	{"charms", `{"ranks.crafting":false}`},
	{"weapons", `{"id":true,"kind":true,"name":true,"rarity":true,"damage":true,"specials":true,"defenseBonus":true,"affinity":true,"slots":true,"skills.skill.id":true,"skills.level":true}`},
}

func main() {
	out := flag.String("out", "data/mhdb", "output directory")
	gameVersion := flag.String("game-version", "", "game version the data matches, e.g. 1.041 (default: keep the recorded one)")
	flag.Parse()

	if err := os.MkdirAll(*out, 0o755); err != nil {
		fail(err)
	}
	// Everything is downloaded before anything is written, so a failed run
	// leaves the previous data intact rather than half replaced.
	client := &http.Client{Timeout: 2 * time.Minute}
	files := map[string][]byte{}
	for _, loc := range game.Locales {
		for _, ep := range endpoints {
			u := fmt.Sprintf("%s/%s/%s", baseURL, loc, ep.path)
			if ep.projection != "" {
				u += "?p=" + url.QueryEscape(ep.projection)
			}
			body, err := get(client, u)
			if err != nil {
				fail(fmt.Errorf("%s: %w", u, err))
			}
			var probe []json.RawMessage
			if err := json.Unmarshal(body, &probe); err != nil {
				fail(fmt.Errorf("%s: invalid JSON array: %w", u, err))
			}
			name := fmt.Sprintf("%s_%s.json", strings.ToLower(loc), ep.path)
			files[name] = body
			fmt.Printf("%-28s %5d entries\n", name, len(probe))
		}
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(*out, name), body, 0o644); err != nil {
			fail(err)
		}
	}
	if err := writeMeta(filepath.Join(*out, "meta.json"), *gameVersion); err != nil {
		fail(err)
	}
}

// writeMeta records the download date and the game version the data matches.
func writeMeta(path, gameVersion string) error {
	var meta game.Meta
	if b, err := os.ReadFile(path); err == nil {
		json.Unmarshal(b, &meta)
	}
	if gameVersion != "" {
		meta.GameVersion = gameVersion
	}
	if meta.GameVersion == "" {
		fmt.Fprintln(os.Stderr, "fetch: warning: game version unknown; pass -game-version")
	}
	meta.Fetched = time.Now().Format(time.DateOnly)
	b, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(b, '\n'), 0o644)
}

func get(c *http.Client, u string) ([]byte, error) {
	resp, err := c.Get(u)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(resp.Body)
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "fetch:", err)
	os.Exit(1)
}

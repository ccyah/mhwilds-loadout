package main

import (
	"os"
	"regexp"
	"slices"
	"strconv"
	"testing"
)

const jsString = `"(?:[^"\\]|\\.)*"`

var (
	trCall   = regexp.MustCompile(`\btr\((` + jsString + `)`)
	entry    = regexp.MustCompile(`(?m)^\s*(` + jsString + `): \{ en: (` + jsString + `), "zh-Hant": (` + jsString + `) \},$`)
	varRegex = regexp.MustCompile(`\{\w+\}`)
)

// TestTranslations checks that every UI string has a translation in each
// language, with the same placeholders, and that no translation is unused.
func TestTranslations(t *testing.T) {
	app, err := os.ReadFile("../../web/app.js")
	if err != nil {
		t.Fatal(err)
	}
	i18n, err := os.ReadFile("../../web/i18n.js")
	if err != nil {
		t.Fatal(err)
	}
	unquote := func(s string) string {
		u, err := strconv.Unquote(s)
		if err != nil {
			t.Fatalf("%s: %v", s, err)
		}
		return u
	}
	vars := func(s string) []string {
		v := varRegex.FindAllString(s, -1)
		slices.Sort(v)
		return slices.Compact(v)
	}

	used := map[string]bool{}
	for _, m := range trCall.FindAllSubmatch(app, -1) {
		used[unquote(string(m[1]))] = true
	}
	have := map[string]bool{}
	for _, m := range entry.FindAllSubmatch(i18n, -1) {
		key := unquote(string(m[1]))
		have[key] = true
		if !used[key] {
			t.Errorf("unused translation %q", key)
		}
		for _, tr := range []string{unquote(string(m[2])), unquote(string(m[3]))} {
			if tr == "" || !slices.Equal(vars(tr), vars(key)) {
				t.Errorf("translation %q of %q: empty or placeholders differ", tr, key)
			}
		}
	}
	for key := range used {
		if !have[key] {
			t.Errorf("missing translation for %q", key)
		}
	}
}

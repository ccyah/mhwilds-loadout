//go:build !solveronly

package game

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestParseRoundTrip(t *testing.T) {
	d, err := Load("../../data/mhdb", "zh-Hans")
	if err != nil {
		t.Skip("game data not available:", err)
	}
	b, err := json.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	p, err := Parse(b)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(d, p) {
		t.Fatal("parsed data differs from loaded data")
	}
}

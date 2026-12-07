//go:build js && wasm

package main

import (
	"context"
	"encoding/json"
	"reflect"
	"syscall/js"
	"testing"

	"mhwilds-loadout/internal/game"
	"mhwilds-loadout/internal/solver"
)

// sameAsJSON checks that toJS(v) matches encoding/json's view of v.
func sameAsJSON(t *testing.T, v any) {
	t.Helper()
	want, _ := json.Marshal(v)
	got := js.Global().Get("JSON").Call("stringify", toJS(v)).String()
	var a, b any
	json.Unmarshal(want, &a)
	json.Unmarshal([]byte(got), &b)
	if !reflect.DeepEqual(a, b) {
		t.Fatalf("toJS differs from encoding/json:\n got %.300s\nwant %.300s", got, want)
	}
}

func TestConversionMatchesJSON(t *testing.T) {
	d, err := game.Load("../../data/mhdb", "zh-Hans")
	if err != nil {
		t.Skip(err)
	}
	sameAsJSON(t, d)

	var back game.Data
	fromJS(toJS(d), &back)
	back.Index()
	if !reflect.DeepEqual(d, &back) {
		t.Fatal("fromJS(toJS(data)) differs from data")
	}

	reqJSON := `{"skills":[{"skill":` + itoa(d.Skills[0].ID) + `,"level":2,"required":true,"min":1}],
		"criteria":["skills","armor_free","defense"],"weapons":[{"key":"w","slots":[3,2]}],
		"useCharms":true,"pinned":{},"maxResults":3}`
	var want solver.Request
	json.Unmarshal([]byte(reqJSON), &want)
	var got solver.Request
	fromJS(js.Global().Get("JSON").Call("parse", reqJSON), &got)
	if !reflect.DeepEqual(want, got) {
		t.Fatalf("request decode: got %+v want %+v", got, want)
	}
	res := solver.Solve(context.Background(), d, &got, nil)
	if len(res.Builds) == 0 {
		t.Fatalf("no builds: %+v", res)
	}
	sameAsJSON(t, res)
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }

//go:build js && wasm

// Command wasm exposes the solver to JavaScript for the static site.
//
// It defines two globals:
//
//	mhwInit(data)                 — load game data (an object shaped like game.Data's JSON)
//	mhwSolve(request, onProgress) — run a search and return the result object
package main

import (
	"context"
	"syscall/js"

	"mhwilds-loadout/internal/game"
	"mhwilds-loadout/internal/solver"
)

var data *game.Data

func main() {
	js.Global().Set("mhwInit", js.FuncOf(func(_ js.Value, args []js.Value) (ret any) {
		defer recoverInto(&ret)
		d := &game.Data{}
		fromJS(args[0], d)
		d.Index()
		data = d
		return nil
	}))
	js.Global().Set("mhwSolve", js.FuncOf(func(_ js.Value, args []js.Value) (ret any) {
		defer recoverInto(&ret)
		var req solver.Request
		fromJS(args[0], &req)
		var progress solver.Progress
		if len(args) > 1 && args[1].Type() == js.TypeFunction {
			cb := args[1]
			progress = func(done, total int) { cb.Invoke(done, total) }
		}
		return toJS(solver.Solve(context.Background(), data, &req, progress))
	}))
	select {}
}

func recoverInto(ret *any) {
	if r := recover(); r != nil {
		msg := "internal error"
		switch e := r.(type) {
		case error:
			msg = e.Error()
		case string:
			msg = e
		}
		*ret = js.ValueOf(map[string]any{"error": msg})
	}
}

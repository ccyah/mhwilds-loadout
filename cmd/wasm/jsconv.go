//go:build js && wasm

package main

import (
	"reflect"
	"strconv"
	"strings"
	"syscall/js"
)

// Converting through syscall/js instead of encoding/json keeps the binary
// much smaller. Both directions follow encoding/json conventions for the
// types the solver exchanges: tagged structs, slices, arrays, maps, scalars.

func toJS(v any) js.Value { return js.ValueOf(toAny(reflect.ValueOf(v))) }

func toAny(v reflect.Value) any {
	switch v.Kind() {
	case reflect.Invalid:
		return nil
	case reflect.Pointer, reflect.Interface:
		if v.IsNil() {
			return nil
		}
		return toAny(v.Elem())
	case reflect.Bool:
		return v.Bool()
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		return v.Int()
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return v.Uint()
	case reflect.Float32, reflect.Float64:
		return v.Float()
	case reflect.String:
		return v.String()
	case reflect.Slice, reflect.Array:
		if v.Kind() == reflect.Slice && v.IsNil() {
			return nil
		}
		out := make([]any, v.Len())
		for i := range out {
			out[i] = toAny(v.Index(i))
		}
		return out
	case reflect.Map:
		if v.IsNil() {
			return nil
		}
		out := make(map[string]any, v.Len())
		for it := v.MapRange(); it.Next(); {
			out[mapKey(it.Key())] = toAny(it.Value())
		}
		return out
	case reflect.Struct:
		out := map[string]any{}
		t := v.Type()
		for i := range t.NumField() {
			name, omit, ok := fieldName(t.Field(i))
			if !ok || omit && v.Field(i).IsZero() {
				continue
			}
			out[name] = toAny(v.Field(i))
		}
		return out
	}
	panic("toJS: unsupported kind " + v.Kind().String())
}

func mapKey(k reflect.Value) string {
	switch k.Kind() {
	case reflect.String:
		return k.String()
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		return strconv.FormatInt(k.Int(), 10)
	}
	panic("toJS: unsupported map key " + k.Kind().String())
}

func fieldName(f reflect.StructField) (name string, omitempty, ok bool) {
	if !f.IsExported() {
		return "", false, false
	}
	tag := f.Tag.Get("json")
	if tag == "-" {
		return "", false, false
	}
	name, opts, _ := strings.Cut(tag, ",")
	if name == "" {
		name = f.Name
	}
	return name, strings.Contains(opts, "omitempty"), true
}

// fromJS decodes j into the value pointed to by ptr. Missing and null
// fields leave the destination unchanged.
func fromJS(j js.Value, ptr any) { decode(j, reflect.ValueOf(ptr).Elem()) }

func decode(j js.Value, v reflect.Value) {
	if j.IsNull() || j.IsUndefined() {
		return
	}
	switch v.Kind() {
	case reflect.Pointer:
		if v.IsNil() {
			v.Set(reflect.New(v.Type().Elem()))
		}
		decode(j, v.Elem())
	case reflect.Bool:
		v.SetBool(j.Truthy())
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		v.SetInt(int64(number(j)))
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		v.SetUint(uint64(number(j)))
	case reflect.Float32, reflect.Float64:
		v.SetFloat(number(j))
	case reflect.String:
		v.SetString(j.String())
	case reflect.Slice:
		n := j.Length()
		s := reflect.MakeSlice(v.Type(), n, n)
		for i := range n {
			decode(j.Index(i), s.Index(i))
		}
		v.Set(s)
	case reflect.Array:
		for i := range min(v.Len(), j.Length()) {
			decode(j.Index(i), v.Index(i))
		}
	case reflect.Map:
		t := v.Type()
		m := reflect.MakeMap(t)
		keys := js.Global().Get("Object").Call("keys", j)
		for i := range keys.Length() {
			ks := keys.Index(i).String()
			k := reflect.New(t.Key()).Elem()
			if k.Kind() == reflect.String {
				k.SetString(ks)
			} else {
				n, err := strconv.ParseInt(ks, 10, 64)
				if err != nil {
					continue
				}
				k.SetInt(n)
			}
			e := reflect.New(t.Elem()).Elem()
			decode(j.Get(ks), e)
			m.SetMapIndex(k, e)
		}
		v.Set(m)
	case reflect.Struct:
		t := v.Type()
		for i := range t.NumField() {
			if name, _, ok := fieldName(t.Field(i)); ok {
				decode(j.Get(name), v.Field(i))
			}
		}
	default:
		panic("fromJS: unsupported kind " + v.Kind().String())
	}
}

// number accepts numeric strings too, as older saved state may hold them.
func number(j js.Value) float64 {
	if j.Type() == js.TypeString {
		f, _ := strconv.ParseFloat(j.String(), 64)
		return f
	}
	return j.Float()
}

//go:build !solveronly

// Loading is excluded from the WebAssembly solver (built with -tags solveronly),
// which receives data already parsed by JavaScript; this keeps encoding/json
// out of the binary.

package game

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
)

// Raw mhdb shapes (only the fields we use).
type rawSkillRef struct {
	Skill struct {
		ID int `json:"id"`
	} `json:"skill"`
	Level int `json:"level"`
}

type rawSkill struct {
	ID          int    `json:"id"`
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Description string `json:"description"`
	Ranks       []struct {
		Level             int    `json:"level"`
		Name              string `json:"name"`
		Description       string `json:"description"`
		SetPiecesRequired int    `json:"setPiecesRequired"`
	} `json:"ranks"`
}

type rawArmor struct {
	ID          int            `json:"id"`
	Kind        string         `json:"kind"`
	Name        string         `json:"name"`
	Rank        string         `json:"rank"`
	Rarity      int            `json:"rarity"`
	Resistances map[string]int `json:"resistances"`
	Defense     struct {
		Base int `json:"base"`
		Max  int `json:"max"`
	} `json:"defense"`
	Skills   []rawSkillRef `json:"skills"`
	Slots    []int         `json:"slots"`
	ArmorSet struct {
		ID   int    `json:"id"`
		Name string `json:"name"`
	} `json:"armorSet"`
}

type rawDeco struct {
	ID     int           `json:"id"`
	Name   string        `json:"name"`
	Kind   string        `json:"kind"`
	Slot   int           `json:"slot"`
	Rarity int           `json:"rarity"`
	Skills []rawSkillRef `json:"skills"`
}

type rawCharm struct {
	ID     int  `json:"id"`
	Random bool `json:"random"`
	Ranks  []struct {
		ID     int           `json:"id"`
		Name   string        `json:"name"`
		Rarity int           `json:"rarity"`
		Skills []rawSkillRef `json:"skills"`
	} `json:"ranks"`
}

type rawWeapon struct {
	ID     int    `json:"id"`
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	Rarity int    `json:"rarity"`
	Damage struct {
		Display int `json:"display"`
	} `json:"damage"`
	Specials []struct {
		Kind    string `json:"kind"`
		Element string `json:"element"`
		Status  string `json:"status"`
		Hidden  bool   `json:"hidden"`
		Damage  struct {
			Display int `json:"display"`
		} `json:"damage"`
	} `json:"specials"`
	DefenseBonus int           `json:"defenseBonus"`
	Affinity     int           `json:"affinity"`
	Slots        []int         `json:"slots"`
	Skills       []rawSkillRef `json:"skills"`
}

func readJSON(dir, name string, v any) error {
	b, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		return fmt.Errorf("%w (run `go run ./cmd/fetch` to download game data)", err)
	}
	if err := json.Unmarshal(b, v); err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	return nil
}

// englishNames maps id -> name for an endpoint, or nil if unavailable.
func englishNames(dir, endpoint string) map[int]string {
	var rows []struct {
		ID    int    `json:"id"`
		Name  string `json:"name"`
		Ranks []struct {
			ID   int    `json:"id"`
			Name string `json:"name"`
		} `json:"ranks"`
	}
	if readJSON(dir, "en_"+endpoint+".json", &rows) != nil {
		return nil
	}
	m := map[int]string{}
	for _, r := range rows {
		m[r.ID] = r.Name
		if endpoint == "charms" {
			for _, rk := range r.Ranks {
				m[rk.ID] = rk.Name
			}
		}
	}
	return m
}

func convSkills(refs []rawSkillRef) []SkillLevel {
	out := make([]SkillLevel, 0, len(refs))
	for _, r := range refs {
		out = append(out, SkillLevel{Skill: r.Skill.ID, Level: r.Level})
	}
	return out
}

func sortedSlots(s []int) []int {
	out := make([]int, 0, len(s))
	for _, v := range s {
		if v > 0 {
			out = append(out, v)
		}
	}
	sort.Sort(sort.Reverse(sort.IntSlice(out)))
	return out
}

// Load reads data/mhdb with names in the given locale (one of Locales) and,
// for other locales, English names as search aliases.
func Load(dir, locale string) (*Data, error) {
	if !slices.Contains(Locales, locale) {
		return nil, fmt.Errorf("unsupported locale %q", locale)
	}
	loc := strings.ToLower(locale) + "_"
	aliases := func(endpoint string) map[int]string {
		if locale == "en" {
			return nil
		}
		return englishNames(dir, endpoint)
	}
	d := &Data{}
	if err := readJSON(dir, "meta.json", &d.Meta); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}

	var rs []rawSkill
	if err := readJSON(dir, loc+"skills.json", &rs); err != nil {
		return nil, err
	}
	en := aliases("skills")
	for _, r := range rs {
		s := &Skill{ID: r.ID, Name: r.Name, NameEn: en[r.ID], Kind: r.Kind, Desc: r.Description}
		for _, rk := range r.Ranks {
			s.Ranks = append(s.Ranks, SkillRank{Level: rk.Level, Name: rk.Name, Desc: rk.Description, Pieces: rk.SetPiecesRequired})
			s.MaxLevel = max(s.MaxLevel, rk.Level)
		}
		d.Skills = append(d.Skills, s)
	}

	d.Index() // armor resolves skill kinds

	var ra []rawArmor
	if err := readJSON(dir, loc+"armor.json", &ra); err != nil {
		return nil, err
	}
	en = aliases("armor")
	for _, r := range ra {
		a := &Armor{
			ID: r.ID, Part: r.Kind, Name: r.Name, NameEn: en[r.ID], Rank: r.Rank, Rarity: r.Rarity,
			Defense: r.Defense.Max, DefenseBase: r.Defense.Base, Slots: sortedSlots(r.Slots),
			SetID: r.ArmorSet.ID, SetName: r.ArmorSet.Name, Skills: []SkillLevel{}, SetSkills: []int{},
		}
		for i, e := range Elements {
			a.Res[i] = r.Resistances[e]
		}
		for _, sr := range r.Skills {
			sk := d.SkillByID[sr.Skill.ID]
			if sk == nil {
				continue
			}
			if sk.IsSet() {
				a.SetSkills = append(a.SetSkills, sk.ID)
			} else {
				a.Skills = append(a.Skills, SkillLevel{Skill: sk.ID, Level: sr.Level})
			}
		}
		d.Armor = append(d.Armor, a)
	}

	var rd []rawDeco
	if err := readJSON(dir, loc+"decorations.json", &rd); err != nil {
		return nil, err
	}
	en = aliases("decorations")
	for _, r := range rd {
		dc := &Decoration{ID: r.ID, Name: r.Name, NameEn: en[r.ID], Kind: r.Kind, Size: r.Slot, Rarity: r.Rarity, Skills: convSkills(r.Skills)}
		d.Decorations = append(d.Decorations, dc)
	}

	var rc []rawCharm
	if err := readJSON(dir, loc+"charms.json", &rc); err != nil {
		return nil, err
	}
	en = aliases("charms")
	for _, r := range rc {
		if r.Random {
			continue
		}
		for _, rk := range r.Ranks {
			c := &Charm{ID: rk.ID, Name: rk.Name, NameEn: en[rk.ID], Rarity: rk.Rarity, Skills: convSkills(rk.Skills)}
			d.Charms = append(d.Charms, c)
		}
	}

	var rw []rawWeapon
	if err := readJSON(dir, loc+"weapons.json", &rw); err != nil {
		return nil, err
	}
	en = aliases("weapons")
	for _, r := range rw {
		w := &Weapon{
			ID: r.ID, Kind: r.Kind, Name: r.Name, NameEn: en[r.ID], Rarity: r.Rarity,
			Attack: r.Damage.Display, Affinity: r.Affinity, Defense: r.DefenseBonus,
			Slots: sortedSlots(r.Slots), Skills: convSkills(r.Skills),
		}
		for _, sp := range r.Specials {
			if sp.Hidden {
				continue
			}
			w.Element = sp.Element + sp.Status
			w.ElemDmg = sp.Damage.Display
			break
		}
		d.Weapons = append(d.Weapons, w)
	}
	d.Index()
	return d, nil
}

// Parse decodes Data previously encoded with encoding/json.
func Parse(b []byte) (*Data, error) {
	d := &Data{}
	if err := json.Unmarshal(b, d); err != nil {
		return nil, err
	}
	d.Index()
	return d, nil
}

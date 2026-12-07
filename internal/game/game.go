// Package game loads and normalizes Monster Hunter Wilds data downloaded by cmd/fetch.
package game

// Armor parts in display order.
var Parts = []string{"head", "chest", "arms", "waist", "legs"}

// Elements in resistance order.
var Elements = []string{"fire", "water", "thunder", "ice", "dragon"}

// Locales lists the supported name languages, as MHDB locale codes.
var Locales = []string{"en", "zh-Hans", "zh-Hant"}

type SkillRank struct {
	Level int    `json:"level"`
	Name  string `json:"name,omitempty"`
	Desc  string `json:"desc"`
	// Pieces is the number of armor pieces required for set/group skill ranks.
	Pieces int `json:"pieces,omitempty"`
}

type Skill struct {
	ID       int         `json:"id"`
	Name     string      `json:"name"`
	NameEn   string      `json:"nameEn,omitempty"`
	Kind     string      `json:"kind"` // armor, weapon, set, group
	Desc     string      `json:"desc"`
	MaxLevel int         `json:"maxLevel"`
	Ranks    []SkillRank `json:"ranks"`
}

// IsSet reports whether the skill activates by counting equipped pieces.
func (s *Skill) IsSet() bool { return s.Kind == "set" || s.Kind == "group" }

// LevelForPieces returns the active level of a set/group skill given a piece count.
func (s *Skill) LevelForPieces(n int) int {
	lv := 0
	for _, r := range s.Ranks {
		if r.Pieces > 0 && n >= r.Pieces {
			lv = max(lv, r.Level)
		}
	}
	return lv
}

// PiecesForLevel returns the piece count needed to activate a set/group skill level.
func (s *Skill) PiecesForLevel(lv int) int {
	for _, r := range s.Ranks {
		if r.Level == lv {
			return r.Pieces
		}
	}
	return 0
}

type SkillLevel struct {
	Skill int `json:"skill"`
	Level int `json:"level"`
}

type Armor struct {
	ID          int          `json:"id"`
	Part        string       `json:"part"`
	Name        string       `json:"name"`
	NameEn      string       `json:"nameEn,omitempty"`
	Rank        string       `json:"rank"`
	Rarity      int          `json:"rarity"`
	Defense     int          `json:"defense"`
	DefenseBase int          `json:"defenseBase"`
	Res         [5]int       `json:"res"`
	Slots       []int        `json:"slots"`
	Skills      []SkillLevel `json:"skills"`
	// SetSkills lists set/group skills this piece counts toward.
	SetSkills []int  `json:"setSkills"`
	SetID     int    `json:"setId"`
	SetName   string `json:"setName"`
}

type Decoration struct {
	ID     int          `json:"id"`
	Name   string       `json:"name"`
	NameEn string       `json:"nameEn,omitempty"`
	Kind   string       `json:"kind"` // armor or weapon
	Size   int          `json:"size"`
	Rarity int          `json:"rarity"`
	Skills []SkillLevel `json:"skills"`
}

// Charm is one craftable charm rank.
type Charm struct {
	ID     int          `json:"id"`
	Name   string       `json:"name"`
	NameEn string       `json:"nameEn,omitempty"`
	Rarity int          `json:"rarity"`
	Skills []SkillLevel `json:"skills"`
}

type Weapon struct {
	ID       int          `json:"id"`
	Kind     string       `json:"kind"`
	Name     string       `json:"name"`
	NameEn   string       `json:"nameEn,omitempty"`
	Rarity   int          `json:"rarity"`
	Attack   int          `json:"attack"`
	Affinity int          `json:"affinity"`
	Element  string       `json:"element,omitempty"`
	ElemDmg  int          `json:"elemDmg,omitempty"`
	Defense  int          `json:"defense"`
	Slots    []int        `json:"slots"`
	Skills   []SkillLevel `json:"skills"`
}

// Meta describes the data snapshot.
type Meta struct {
	GameVersion string `json:"gameVersion"` // game version the data matches, e.g. "1.041"
	Fetched     string `json:"fetched"`     // date the data was downloaded, YYYY-MM-DD
}

type Data struct {
	Meta        Meta          `json:"meta"`
	Skills      []*Skill      `json:"skills"`
	Armor       []*Armor      `json:"armor"`
	Decorations []*Decoration `json:"decorations"`
	Charms      []*Charm      `json:"charms"`
	Weapons     []*Weapon     `json:"weapons"`

	SkillByID  map[int]*Skill      `json:"-"`
	ArmorByID  map[int]*Armor      `json:"-"`
	DecoByID   map[int]*Decoration `json:"-"`
	CharmByID  map[int]*Charm      `json:"-"`
	WeaponByID map[int]*Weapon     `json:"-"`
}

// Index builds the lookup maps from the slices.
func (d *Data) Index() {
	d.SkillByID = map[int]*Skill{}
	for _, x := range d.Skills {
		d.SkillByID[x.ID] = x
	}
	d.ArmorByID = map[int]*Armor{}
	for _, x := range d.Armor {
		d.ArmorByID[x.ID] = x
	}
	d.DecoByID = map[int]*Decoration{}
	for _, x := range d.Decorations {
		d.DecoByID[x.ID] = x
	}
	d.CharmByID = map[int]*Charm{}
	for _, x := range d.Charms {
		d.CharmByID[x.ID] = x
	}
	d.WeaponByID = map[int]*Weapon{}
	for _, x := range d.Weapons {
		d.WeaponByID[x.ID] = x
	}
}

// DecoSkillKind maps each skill that some decoration provides to the decoration kind
// (armor or weapon) whose slots it needs.
func (d *Data) DecoSkillKind() map[int]string {
	m := map[int]string{}
	for _, dc := range d.Decorations {
		for _, s := range dc.Skills {
			m[s.Skill] = dc.Kind
		}
	}
	return m
}

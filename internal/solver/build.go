package solver

import (
	"slices"
	"sort"
)

const maxAlts = 40

var outputOrder = []string{"weapon", "head", "chest", "arms", "waist", "legs", "charm"}

// concreteSlot is one physical slot on a piece in the output build.
type concreteSlot struct {
	piece int
	idx   int
	size  int
	deco  *int
}

// build expands a found combination into a full loadout with decorations placed.
func (s *searcher) build(f found) *Build {
	w := s.newWorker()
	for d, ci := range f.pick {
		w.apply(s.parts[d].classes[ci], 1)
	}
	w.eval(len(s.parts))

	reps := map[string]*class{}
	for d, ci := range f.pick {
		reps[s.parts[d].name] = s.parts[d].classes[ci]
	}

	b := &Build{Score: f.score, FreeArmor: make([]int, maxSlot+1), FreeWeapon: make([]int, maxSlot+1)}
	for _, name := range outputOrder {
		cl := reps[name]
		c := cl.members[0]
		p := &Piece{
			Source: c.source, Part: name, ID: c.id, Key: c.key, Name: c.name, Rarity: c.rarity, Defense: c.def,
			Slots: orEmpty(c.aslots), WeaponSlots: orEmpty(c.wslots),
			Decos: make([]int, len(c.aslots)), WeaponDecos: make([]int, len(c.wslots)), Alts: []Alt{},
		}
		for _, m := range cl.members[1:min(len(cl.members), maxAlts+1)] {
			p.Alts = append(p.Alts, Alt{ID: m.id, Key: m.key, Name: m.name})
		}
		b.Pieces = append(b.Pieces, p)
		b.Defense += c.def
		for e := range 5 {
			b.Res[e] += c.res[e]
		}
	}

	for side := range 2 {
		c := s.sides[side]
		var cum [maxSlot + 1]int16
		if side == sideArm {
			cum = w.ca
		} else {
			cum = w.cw
		}
		idxs := c.decorations(w.memo[side], w.have[side], countsFromCum(&cum), w.sr[side])
		var slots []concreteSlot
		for pi, p := range b.Pieces {
			arr := p.Decos
			sizes := p.Slots
			if side == sideWpn {
				arr, sizes = p.WeaponDecos, p.WeaponSlots
			}
			for i, sz := range sizes {
				slots = append(slots, concreteSlot{piece: pi, idx: i, size: sz, deco: &arr[i]})
			}
		}
		decos := make([]sideDeco, 0, len(idxs))
		for _, i := range idxs {
			decos = append(decos, c.decos[i])
		}
		sort.SliceStable(decos, func(a, b int) bool { return decos[a].size > decos[b].size })
		for _, dc := range decos {
			bestJ := -1
			for j, sl := range slots {
				if *sl.deco == 0 && sl.size >= int(dc.size) && (bestJ < 0 || sl.size < slots[bestJ].size) {
					bestJ = j
				}
			}
			if bestJ >= 0 {
				*slots[bestJ].deco = dc.id
			}
		}
		for _, sl := range slots {
			if *sl.deco == 0 {
				if side == sideArm {
					b.FreeArmor[sl.size]++
				} else {
					b.FreeWeapon[sl.size]++
				}
			}
		}
	}

	b.Skills = s.skillTotals(b, reps)
	return b
}

func orEmpty(s []int) []int {
	if s == nil {
		return []int{}
	}
	return s
}

// skillTotals sums every skill on the build, including ones not targeted.
func (s *searcher) skillTotals(b *Build, reps map[string]*class) []SkillTotal {
	lv := map[int]int{}
	pieces := map[int]int{}
	for _, name := range outputOrder {
		c := reps[name].members[0]
		for _, sl := range c.skills {
			lv[sl.Skill] += sl.Level
		}
		for _, id := range c.setSkls {
			pieces[id]++
		}
	}
	for _, p := range b.Pieces {
		for _, id := range slices.Concat(p.Decos, p.WeaponDecos) {
			if dc := s.data.DecoByID[id]; dc != nil {
				for _, sl := range dc.Skills {
					lv[sl.Skill] += sl.Level
				}
			}
		}
	}
	var out []SkillTotal
	for id, v := range lv {
		if sk := s.data.SkillByID[id]; sk != nil {
			out = append(out, SkillTotal{Skill: id, Level: min(v, sk.MaxLevel)})
		}
	}
	for id, n := range pieces {
		if sk := s.data.SkillByID[id]; sk != nil {
			out = append(out, SkillTotal{Skill: id, Level: sk.LevelForPieces(n), Pieces: n})
		}
	}
	rank := map[int]int{}
	for i, r := range s.rel {
		rank[r.sk.ID] = i
	}
	sort.SliceStable(out, func(a, b int) bool {
		ra, oka := rank[out[a].Skill]
		rb, okb := rank[out[b].Skill]
		if oka != okb {
			return oka
		}
		if oka {
			return ra < rb
		}
		if out[a].Level != out[b].Level {
			return out[a].Level > out[b].Level
		}
		return out[a].Skill < out[b].Skill
	})
	return out
}

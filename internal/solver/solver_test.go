package solver

import (
	"context"
	"math/rand/v2"
	"slices"
	"testing"

	"mhwilds-loadout/internal/game"
)

func loadData(t testing.TB) *game.Data {
	t.Helper()
	d, err := game.Load("../../data/mhdb", "zh-Hans")
	if err != nil {
		t.Skip("game data not available:", err)
	}
	return d
}

// verify recomputes a build's skills from its pieces and decorations and
// checks slot sizes and decoration kinds.
func verify(t *testing.T, d *game.Data, req *Request, b *Build) map[int]int {
	t.Helper()
	lv := map[int]int{}
	pieces := map[int]int{}
	for _, p := range b.Pieces {
		switch p.Source {
		case "armor":
			a := d.ArmorByID[p.ID]
			for _, s := range a.Skills {
				lv[s.Skill] += s.Level
			}
			for _, s := range a.SetSkills {
				pieces[s]++
			}
		case "charm":
			for _, s := range d.CharmByID[p.ID].Skills {
				lv[s.Skill] += s.Level
			}
		case "weapon":
			for _, s := range d.WeaponByID[p.ID].Skills {
				lv[s.Skill] += s.Level
			}
		}
		check := func(slots, decos []int, kind string) {
			for i, id := range decos {
				if id == 0 {
					continue
				}
				dc := d.DecoByID[id]
				if dc.Kind != kind || dc.Size > slots[i] {
					t.Fatalf("decoration %s does not fit %s slot %d on %s", dc.Name, kind, slots[i], p.Name)
				}
				for _, s := range dc.Skills {
					lv[s.Skill] += s.Level
				}
			}
		}
		check(p.Slots, p.Decos, "armor")
		check(p.WeaponSlots, p.WeaponDecos, "weapon")
	}
	for id, n := range pieces {
		lv[id] = d.SkillByID[id].LevelForPieces(n)
	}
	for id := range lv {
		lv[id] = min(lv[id], d.SkillByID[id].MaxLevel)
	}
	return lv
}

func TestRealisticQuery(t *testing.T) {
	d := loadData(t)
	req := &Request{
		Skills: []SkillTarget{
			{Skill: 57, Level: 5, Required: true},  // 弱点特效
			{Skill: 144, Level: 5, Required: true}, // 挑战者
			{Skill: 72, Level: 5, Required: true},  // 攻击
			{Skill: 22, Level: 5, Required: true},  // 超会心
			{Skill: 154, Level: 5},                 // 无伤
			{Skill: 99, Level: 3},                  // 精神抖擞
		},
		Criteria:   []string{CritSkills, CritArmorFree, CritDefense},
		Weapons:    []WeaponSpec{{Key: "w", Slots: []int{3, 3, 3}}},
		UseCharms:  true,
		MaxResults: 10,
	}
	res := Solve(context.Background(), d, req, nil)
	if res.Error != "" {
		t.Fatal(res.Error)
	}
	t.Logf("relaxed=%v %dms nodes=%d leaves=%d classes=%v", res.Relaxed, res.Stats.ElapsedMs, res.Stats.Nodes, res.Stats.Leaves, res.Stats.Classes)
	if len(res.Builds) == 0 {
		t.Fatal("no builds")
	}
	for _, b := range res.Builds {
		lv := verify(t, d, req, b)
		if !res.Relaxed {
			for _, s := range req.Skills {
				if lv[s.Skill] < s.requiredLevel() {
					t.Fatalf("required skill %d at %d", s.Skill, lv[s.Skill])
				}
			}
		}
	}
	b := res.Builds[0]
	for _, b := range res.Builds[:min(3, len(res.Builds))] {
		t.Logf("score %v def=%d", b.Score, b.Defense)
		for _, p := range b.Pieces {
			t.Logf("  %s %v %v | %v %v", p.Name, p.Slots, p.Decos, p.WeaponSlots, p.WeaponDecos)
		}
	}
	_ = b
}

// TestAgainstBruteForce compares the solver's best score with exhaustive
// enumeration on random small instances.
func TestAgainstBruteForce(t *testing.T) {
	d := loadData(t)
	rng := rand.New(rand.NewPCG(1, 2))
	var armorSkills, weaponSkills []int
	for _, s := range d.Skills {
		switch s.Kind {
		case "armor":
			armorSkills = append(armorSkills, s.ID)
		case "weapon":
			weaponSkills = append(weaponSkills, s.ID)
		}
	}
	feasibleN := 0
	defer func() { t.Logf("%d feasible instances compared", feasibleN) }()
	for iter := range 40 {
		// Restrict each part to a few random pieces so brute force is cheap.
		var excl []int
		keep := map[int]bool{}
		for _, p := range game.Parts {
			var ids []int
			for _, a := range d.Armor {
				if a.Part == p && a.Rarity >= 5 {
					ids = append(ids, a.ID)
				}
			}
			rng.Shuffle(len(ids), func(i, j int) { ids[i], ids[j] = ids[j], ids[i] })
			for _, id := range ids[:6] {
				keep[id] = true
			}
		}
		for _, a := range d.Armor {
			if !keep[a.ID] {
				excl = append(excl, a.ID)
			}
		}
		var targets []SkillTarget
		used := map[int]bool{}
		pick := func(pool []int, required bool) {
			id := pool[rng.IntN(len(pool))]
			if used[id] {
				return
			}
			used[id] = true
			lvl := 1 + rng.IntN(d.SkillByID[id].MaxLevel)
			targets = append(targets, SkillTarget{Skill: id, Level: lvl, Required: required, Min: rng.IntN(lvl + 1)})
		}
		// Use skills present on the kept armor so requirements are plausible.
		var present []int
		for id := range keep {
			for _, s := range d.ArmorByID[id].Skills {
				present = append(present, s.Skill)
			}
		}
		slices.Sort(present)
		for range 2 {
			pick(present, true)
		}
		pick(armorSkills, false)
		pick(weaponSkills, rng.IntN(2) == 0)
		pick(present, false)
		counts := map[int]int{}
		for _, dc := range d.Decorations {
			if rng.IntN(4) == 0 {
				counts[dc.ID] = 1 + rng.IntN(2)
			}
		}
		req := &Request{
			Skills:       targets,
			Criteria:     []string{CritSkills, CritArmorFree, CritWeaponFree, CritDefense},
			Weapons:      []WeaponSpec{{Key: "w", Slots: []int{3, 2, 1}}},
			UseCharms:    true,
			ExcludeArmor: excl,
			DecoCounts:   counts,
			MaxResults:   5,
		}
		res := Solve(context.Background(), d, req, nil)
		if res.Error != "" {
			t.Fatal(res.Error)
		}
		want, feasible := bruteForce(t, d, req)
		if !feasible {
			if !res.Relaxed {
				t.Fatalf("iter %d: brute force infeasible but solver found builds", iter)
			}
			continue
		}
		feasibleN++
		if res.Relaxed || len(res.Builds) == 0 {
			t.Fatalf("iter %d: solver found nothing, brute force best %v", iter, want)
		}
		if cmpScore(res.Builds[0].Score, want) != 0 {
			t.Fatalf("iter %d: solver %v, brute force %v", iter, res.Builds[0].Score, want)
		}
		for _, b := range res.Builds {
			lv := verify(t, d, req, b)
			for _, s := range targets {
				if lv[s.Skill] < s.requiredLevel() {
					t.Fatalf("iter %d: required skill %d at %d", iter, s.Skill, lv[s.Skill])
				}
			}
		}
	}
}

// bruteForce enumerates every candidate combination with the solver's leaf
// evaluation, but without class merging, dominance or bounds.
func bruteForce(t *testing.T, d *game.Data, req *Request) ([]int32, bool) {
	s, err := newSearcher(d, req, false)
	if err != nil {
		t.Fatal(err)
	}
	_, cands, err := s.collect(req)
	if err != nil {
		t.Fatal(err)
	}
	s.parts = nil
	for _, cs := range cands {
		p := &part{}
		for _, c := range cs {
			cl, _ := s.newClass(c)
			p.classes = append(p.classes, cl)
		}
		s.parts = append(s.parts, p)
	}
	s.buildSuffix()
	w := s.newWorker()
	var best []int32
	var rec func(dp int)
	rec = func(dp int) {
		if dp == len(s.parts) {
			if w.eval(dp) && (best == nil || cmpScore(w.score, best) > 0) {
				best = slices.Clone(w.score)
			}
			return
		}
		for _, c := range s.parts[dp].classes {
			w.apply(c, 1)
			rec(dp + 1)
			w.apply(c, -1)
		}
	}
	rec(0)
	return best, best != nil
}

// TestSideOptimizeAgainstEnumeration checks the decoration optimizer against
// enumerating every decoration multiset on random weapon-side instances.
func TestSideOptimizeAgainstEnumeration(t *testing.T) {
	d := loadData(t)
	rng := rand.New(rand.NewPCG(3, 4))
	var weaponSkills []int
	for _, s := range d.Skills {
		if s.Kind == "weapon" {
			weaponSkills = append(weaponSkills, s.ID)
		}
	}
	checked := 0
	for range 300 {
		var targets []SkillTarget
		used := map[int]bool{}
		for range 2 + rng.IntN(3) {
			id := weaponSkills[rng.IntN(len(weaponSkills))]
			if !used[id] {
				used[id] = true
				lvl := 1 + rng.IntN(d.SkillByID[id].MaxLevel)
				targets = append(targets, SkillTarget{Skill: id, Level: lvl, Required: rng.IntN(2) == 0, Min: rng.IntN(lvl + 1)})
			}
		}
		crit := []string{CritSkills, CritWeaponFree}
		if rng.IntN(3) == 0 {
			crit = []string{CritWeaponFree, CritSkills}
		}
		counts := map[int]int{}
		for _, dc := range d.Decorations {
			if dc.Kind == "weapon" && rng.IntN(2) == 0 {
				counts[dc.ID] = rng.IntN(3)
			}
		}
		s, err := newSearcher(d, &Request{Skills: targets, Criteria: crit, DecoCounts: counts}, false)
		if err != nil {
			t.Fatal(err)
		}
		c := s.sides[sideWpn]
		if len(c.rel) == 0 {
			continue
		}
		var n slotCounts
		for range 1 + rng.IntN(5) {
			n[1+rng.IntN(3)]++
		}
		have := make([]int8, len(c.rel))
		for l := range have {
			have[l] = int8(rng.IntN(int(c.target[l]) + 1))
		}
		got := c.optimize(newSideMemo(), have, n)
		want := enumerateSide(c, sidePool(s, d, sideWpn, counts), have, n)
		if (want == nil) != !got.ok {
			t.Fatalf("feasibility mismatch: got ok=%v want %v", got.ok, want)
		}
		if want == nil {
			continue
		}
		checked++
		if g := sideVector(c, got.level, got.free); cmpScore(g, want) != 0 {
			t.Fatalf("targets %v slots %v have %v: got %v want %v", targets, n, have, g, want)
		}
	}
	t.Logf("checked %d feasible instances", checked)
}

func sideVector(c *sideCfg, level []int8, free slotCounts) []int32 {
	var v []int32
	for _, cp := range c.comps {
		if cp.free {
			for k := maxSlot; k >= 1; k-- {
				v = append(v, int32(free[k]))
			}
		} else {
			v = append(v, int32(min(level[cp.local], cp.cap)))
		}
	}
	return v
}

// sidePool lists every owned decoration for a side, before any pruning, with
// limit set from counts.
func sidePool(s *searcher, d *game.Data, side int, counts map[int]int) []sideDeco {
	kind := []string{"armor", "weapon"}[side]
	c := s.sides[side]
	var pool []sideDeco
	for _, dc := range d.Decorations {
		cnt, limited := counts[dc.ID]
		if dc.Kind != kind || limited && cnt == 0 {
			continue
		}
		sd := sideDeco{id: dc.ID, size: int8(dc.Size), limit: int8(cnt)}
		for _, sl := range dc.Skills {
			for l, ri := range c.rel {
				if s.rel[ri].sk.ID == sl.Skill {
					sd.add = append(sd.add, skillAdd{l, int8(sl.Level)})
				}
			}
		}
		if len(sd.add) > 0 {
			pool = append(pool, sd)
		}
	}
	return pool
}

// enumerateSide tries every assignment of decorations from pool (or nothing)
// to each slot, respecting decoration limits.
func enumerateSide(c *sideCfg, pool []sideDeco, have []int8, n slotCounts) []int32 {
	var slots []int
	for k := 1; k <= maxSlot; k++ {
		for range n[k] {
			slots = append(slots, k)
		}
	}
	var best []int32
	lv := make([]int8, len(have))
	used := make([]int, len(pool))
	var free slotCounts
	var rec func(i int)
	rec = func(i int) {
		if i == len(slots) {
			out := make([]int8, len(have))
			for l := range have {
				out[l] = min(c.target[l], have[l]+lv[l])
				if out[l] < c.minLvl[l] {
					return
				}
			}
			if v := sideVector(c, out, free); best == nil || cmpScore(v, best) > 0 {
				best = v
			}
			return
		}
		free[slots[i]]++
		rec(i + 1)
		free[slots[i]]--
		for j := range pool {
			dc := &pool[j]
			if int(dc.size) > slots[i] || used[j] == int(dc.limit) && dc.limit > 0 {
				continue
			}
			used[j]++
			for _, a := range dc.add {
				lv[a.local] += a.lvl
			}
			rec(i + 1)
			for _, a := range dc.add {
				lv[a.local] -= a.lvl
			}
			used[j]--
		}
	}
	rec(0)
	return best
}

// A limited decoration must not hide a weaker unlimited one: with one A2 and
// any number of A1 for two slots, the best is A2+A1.
func TestDecorationLimitKeepsDominated(t *testing.T) {
	c := &sideCfg{rel: []int{0}, target: []int8{4}, minLvl: []int8{0}, comps: []sideComp{{local: 0, cap: 4}}}
	pool := []sideDeco{
		{id: 1, size: 3, add: []skillAdd{{0, 2}}, limit: 1},
		{id: 2, size: 3, add: []skillAdd{{0, 1}}},
	}
	c.prepare(pool)
	n := slotCounts{3: 2}
	got := c.optimize(newSideMemo(), []int8{0}, n)
	want := enumerateSide(c, pool, []int8{0}, n)
	if g := sideVector(c, got.level, got.free); cmpScore(g, want) != 0 {
		t.Fatalf("got %v want %v", g, want)
	}
	if want[0] != 3 {
		t.Fatalf("enumeration gave %v, want level 3", want)
	}
}

// TestOutOfRangeInput checks that out-of-range levels and slot counts, which
// can arrive from edited files or share links, act like their clamped values.
func TestOutOfRangeInput(t *testing.T) {
	d := loadData(t)
	req := func(level int, charm CustomCharm) *Request {
		return &Request{
			Skills:       []SkillTarget{{Skill: 57, Level: level, Required: true}}, // 弱点特效
			Criteria:     []string{CritSkills, CritArmorFree},
			CustomCharms: []CustomCharm{charm},
			MaxResults:   5,
		}
	}
	huge := CustomCharm{Key: "c", Skills: []game.SkillLevel{{Skill: 57, Level: 1000}}, Slots: slices.Repeat([]int{3}, 300)}
	sane := CustomCharm{Key: "c", Skills: []game.SkillLevel{{Skill: 57, Level: 5}}, Slots: []int{3, 3, 3}}
	got := Solve(context.Background(), d, req(200, huge), nil)
	want := Solve(context.Background(), d, req(5, sane), nil)
	if got.Error != "" || got.Relaxed || len(got.Builds) == 0 {
		t.Fatalf("got error %q, relaxed %v, %d builds", got.Error, got.Relaxed, len(got.Builds))
	}
	if !slices.Equal(got.Builds[0].Score, want.Builds[0].Score) {
		t.Fatalf("score %v, want %v", got.Builds[0].Score, want.Builds[0].Score)
	}
}

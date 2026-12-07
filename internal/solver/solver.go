// Package solver finds the lexicographically best Monster Hunter Wilds loadouts
// for a set of skill targets and ordered ranking criteria.
//
// The search is exact: every armor/charm/weapon combination is either evaluated
// or pruned by a provable bound, and decorations are assigned optimally.
package solver

import (
	"context"
	"errors"
	"runtime"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"mhwilds-loadout/internal/game"
)

// SkillTarget asks for a skill up to Level. If Required, levels up to Min
// (or Level when Min is unset) are a hard constraint; the rest is maximized.
type SkillTarget struct {
	Skill    int  `json:"skill"`
	Level    int  `json:"level"`
	Required bool `json:"required"`
	Min      int  `json:"min,omitempty"`
}

// requiredLevel returns the hard-constraint level, 0 if none.
func (t SkillTarget) requiredLevel() int {
	if !t.Required {
		return 0
	}
	if t.Min > 0 && t.Min < t.Level {
		return t.Min
	}
	return t.Level
}

// CustomCharm is a user-owned charm (e.g. an appraised talisman).
type CustomCharm struct {
	Key         string            `json:"key"`
	Name        string            `json:"name"`
	Skills      []game.SkillLevel `json:"skills"`
	Slots       []int             `json:"slots"`
	WeaponSlots []int             `json:"weaponSlots"`
}

// WeaponSpec is a database weapon (ID > 0) or a custom one.
type WeaponSpec struct {
	ID        int               `json:"id,omitempty"`
	Key       string            `json:"key,omitempty"`
	Name      string            `json:"name,omitempty"`
	Slots     []int             `json:"slots"`
	Skills    []game.SkillLevel `json:"skills"`
	SetSkills []int             `json:"setSkills"`
}

// Ranking criteria identifiers.
const (
	CritSkills     = "skills"
	CritArmorFree  = "armor_free"
	CritWeaponFree = "weapon_free"
	CritDefense    = "defense"
	CritResTotal   = "res_total"
	critResPrefix  = "res_"
)

type Request struct {
	Skills        []SkillTarget  `json:"skills"`
	Criteria      []string       `json:"criteria"`
	Weapons       []WeaponSpec   `json:"weapons"`
	UseCharms     bool           `json:"useCharms"`
	CustomCharms  []CustomCharm  `json:"customCharms"`
	Pinned        map[string]int `json:"pinned"`
	ExcludeArmor  []int          `json:"excludeArmor"`
	ExcludeDecos  []int          `json:"excludeDecos"`
	DecoCounts    map[int]int    `json:"decoCounts"` // decorations owned in limited numbers; absent means unlimited
	ExcludeCharms []int          `json:"excludeCharms"`
	Transcend     bool           `json:"transcend"`
	MinRarity     int            `json:"minRarity"`
	MaxResults    int            `json:"maxResults"`
}

type Alt struct {
	ID   int    `json:"id,omitempty"`
	Key  string `json:"key,omitempty"`
	Name string `json:"name"`
}

type Piece struct {
	Source      string `json:"source"` // armor, charm, customCharm, weapon, customWeapon, none
	Part        string `json:"part"`
	ID          int    `json:"id,omitempty"`
	Key         string `json:"key,omitempty"`
	Name        string `json:"name"`
	Rarity      int    `json:"rarity,omitempty"`
	Defense     int    `json:"defense"`
	Slots       []int  `json:"slots"`
	WeaponSlots []int  `json:"weaponSlots"`
	Decos       []int  `json:"decos"`       // decoration ID per armor slot, 0 = empty
	WeaponDecos []int  `json:"weaponDecos"` // decoration ID per weapon slot, 0 = empty
	Alts        []Alt  `json:"alts"`
}

type SkillTotal struct {
	Skill  int `json:"skill"`
	Level  int `json:"level"`
	Pieces int `json:"pieces,omitempty"`
}

type Build struct {
	Score      []int32      `json:"score"`
	Pieces     []*Piece     `json:"pieces"` // weapon, head..legs, charm
	Skills     []SkillTotal `json:"skills"`
	Defense    int          `json:"defense"`
	Res        [5]int       `json:"res"`
	FreeArmor  []int        `json:"freeArmor"`  // free armor slots by level, index 0 unused
	FreeWeapon []int        `json:"freeWeapon"` // free weapon slots by level, index 0 unused
}

type Stats struct {
	ElapsedMs int64          `json:"elapsedMs"`
	Nodes     int64          `json:"nodes"`
	Leaves    int64          `json:"leaves"`
	Classes   map[string]int `json:"classes"`
}

// Error codes in Result.Error, for the UI to translate. ErrNoArmor is
// followed by the armor part.
const (
	ErrNoSkills = "no-skills"
	ErrNoArmor  = "no-armor:"
)

type Result struct {
	Builds []*Build `json:"builds"`
	// Relaxed is set when no build meets every required skill; builds then
	// maximize required skills in list order instead.
	Relaxed   bool   `json:"relaxed"`
	Cancelled bool   `json:"cancelled"`
	Stats     Stats  `json:"stats"`
	Error     string `json:"error,omitempty"`
}

// Progress reports search progress as completed and total work units.
type Progress func(done, total int)

const (
	sideNone = -1
	sideArm  = 0
	sideWpn  = 1
)

type relSkill struct {
	sk     *game.Skill
	target int8
	want   int8 // level the user marked as required
	min    int8 // hard-constraint level in this run (0 when relaxed)
	cap    int8 // contribution cap: target level, or piece count for set skills
	side   int
	local  int
}

type candidate struct {
	source  string
	part    string
	id      int
	key     string
	name    string
	rarity  int
	def     int
	res     [5]int
	aslots  []int
	wslots  []int
	skills  []game.SkillLevel
	setSkls []int
}

type class struct {
	members []*candidate
	sk      []int8
	ca      [maxSlot + 1]int8 // ca[k] = number of armor slots of level >= k
	cw      [maxSlot + 1]int8
	def     int32
	res     [5]int32
}

type part struct {
	name    string
	classes []*class
}

type compKind int

const (
	compSkill compKind = iota
	compFreeA
	compFreeW
	compDef
	compRes
	compResTotal
)

type comp struct {
	kind compKind
	idx  int  // relevant skill index, slot level or element index
	cap  int8 // skill level cap for compSkill
	req  bool // compSkill: progress toward the required level
}

type found struct {
	score []int32
	pick  []int
}

type searcher struct {
	data   *game.Data
	req    *Request
	rel    []relSkill
	relIdx map[int]int // skill ID -> index in rel
	sides  [2]*sideCfg
	parts  []*part
	comps  []comp

	useDef      bool
	useRes      [5]bool
	useResTotal bool

	sufSk [][]int16
	sufCA [][maxSlot + 1]int16
	// eqSkills[k] lists required armor skills whose decorations are all
	// single-skill level 1 with size >= k; sufEq bounds their slot equivalents.
	eqSkills [maxSlot + 1][]int
	sufEq    [][maxSlot + 1]int16
	sufCW    [][maxSlot + 1]int16
	sufDef   []int32
	sufRes   [][5]int32

	maxN  int
	mu    sync.Mutex
	best  []found
	worst atomic.Pointer[[]int32]

	stop   atomic.Bool
	nodes  atomic.Int64
	leaves atomic.Int64
}

// Solve runs the search. If no build satisfies all required skills it retries
// with required skills treated as top-priority optional ones.
func Solve(ctx context.Context, d *game.Data, req *Request, progress Progress) *Result {
	start := time.Now()
	res := solveOnce(ctx, d, req, false, progress)
	if res.Error == "" && !res.Cancelled && len(res.Builds) == 0 && hasRequired(req) {
		res = solveOnce(ctx, d, req, true, progress)
		res.Relaxed = true
	}
	res.Stats.ElapsedMs = time.Since(start).Milliseconds()
	return res
}

func hasRequired(req *Request) bool {
	for _, s := range req.Skills {
		if s.Required {
			return true
		}
	}
	return false
}

func solveOnce(ctx context.Context, d *game.Data, req *Request, relaxed bool, progress Progress) *Result {
	s, err := newSearcher(d, req, relaxed)
	if err != nil {
		return &Result{Error: err.Error()}
	}
	s.run(ctx, progress)
	out := &Result{Cancelled: ctx.Err() != nil}
	out.Stats.Nodes = s.nodes.Load()
	out.Stats.Leaves = s.leaves.Load()
	out.Stats.Classes = map[string]int{}
	for _, p := range s.parts {
		out.Stats.Classes[p.name] = len(p.classes)
	}
	for _, f := range s.best {
		out.Builds = append(out.Builds, s.build(f))
	}
	return out
}

func newSearcher(d *game.Data, req *Request, relaxed bool) (*searcher, error) {
	s := &searcher{data: d, req: req, maxN: req.MaxResults}
	if s.maxN <= 0 {
		s.maxN = 20
	}
	s.maxN = min(s.maxN, 200)

	decoKind := d.DecoSkillKind()
	seen := map[int]bool{}
	for _, t := range req.Skills {
		sk := d.SkillByID[t.Skill]
		if sk == nil || seen[t.Skill] || t.Level <= 0 {
			continue
		}
		seen[t.Skill] = true
		r := relSkill{sk: sk, target: int8(min(t.Level, sk.MaxLevel)), side: sideNone}
		r.want = int8(min(t.requiredLevel(), int(r.target)))
		if !relaxed {
			r.min = r.want
		}
		if sk.IsSet() {
			r.cap = int8(sk.PiecesForLevel(int(r.target)))
			if r.cap == 0 {
				continue
			}
		} else {
			r.cap = r.target
			switch decoKind[sk.ID] {
			case "armor":
				r.side = sideArm
			case "weapon":
				r.side = sideWpn
			}
		}
		s.rel = append(s.rel, r)
	}
	if len(s.rel) == 0 {
		return nil, errors.New(ErrNoSkills)
	}
	s.relIdx = map[int]int{}
	for i, r := range s.rel {
		s.relIdx[r.sk.ID] = i
	}

	s.buildComps(req, relaxed)
	s.buildSides(req)
	if err := s.buildParts(req); err != nil {
		return nil, err
	}
	s.buildSuffix()
	return s, nil
}

func (s *searcher) buildComps(req *Request, relaxed bool) {
	crit := slices.Clone(req.Criteria)
	if !slices.Contains(crit, CritSkills) {
		crit = append([]string{CritSkills}, crit...)
	}
	if relaxed {
		for i, r := range s.rel {
			if r.want > 0 {
				s.comps = append(s.comps, comp{kind: compSkill, idx: i, cap: r.want, req: true})
			}
		}
	}
	for _, c := range crit {
		switch {
		case c == CritSkills:
			for i, r := range s.rel {
				if r.target > r.min && !(relaxed && r.want == r.target) {
					s.comps = append(s.comps, comp{kind: compSkill, idx: i, cap: r.target})
				}
			}
		case c == CritArmorFree:
			for k := maxSlot; k >= 1; k-- {
				s.comps = append(s.comps, comp{kind: compFreeA, idx: k})
			}
		case c == CritWeaponFree:
			for k := maxSlot; k >= 1; k-- {
				s.comps = append(s.comps, comp{kind: compFreeW, idx: k})
			}
		case c == CritDefense:
			s.useDef = true
			s.comps = append(s.comps, comp{kind: compDef, idx: 0})
		case c == CritResTotal:
			s.useResTotal = true
			s.comps = append(s.comps, comp{kind: compResTotal, idx: 0})
		case strings.HasPrefix(c, critResPrefix):
			if e := slices.Index(game.Elements, strings.TrimPrefix(c, critResPrefix)); e >= 0 {
				s.useRes[e] = true
				s.comps = append(s.comps, comp{kind: compRes, idx: e})
			}
		}
	}
}

func (s *searcher) buildSides(req *Request) {
	excl := toSet(req.ExcludeDecos)
	for side, kind := range []string{"armor", "weapon"} {
		c := &sideCfg{}
		localOf := map[int]int{}
		for i := range s.rel {
			r := &s.rel[i]
			if r.side != side {
				continue
			}
			r.local = len(c.rel)
			localOf[r.sk.ID] = r.local
			c.rel = append(c.rel, i)
			c.target = append(c.target, r.target)
			c.minLvl = append(c.minLvl, r.min)
		}
		for _, cp := range s.comps {
			switch {
			case cp.kind == compSkill && s.rel[cp.idx].side == side:
				c.comps = append(c.comps, sideComp{local: s.rel[cp.idx].local, cap: cp.cap})
			case cp.kind == compFreeA && side == sideArm && cp.idx == maxSlot,
				cp.kind == compFreeW && side == sideWpn && cp.idx == maxSlot:
				c.comps = append(c.comps, sideComp{free: true})
			}
		}
		var decos []sideDeco
		for _, dc := range s.data.Decorations {
			cnt, limited := req.DecoCounts[dc.ID]
			if dc.Kind != kind || excl[dc.ID] || limited && cnt <= 0 {
				continue
			}
			sd := sideDeco{id: dc.ID, size: int8(dc.Size)}
			if limited {
				sd.limit = int8(min(cnt, maxLimit))
			}
			for _, sl := range dc.Skills {
				if l, ok := localOf[sl.Skill]; ok {
					sd.add = append(sd.add, skillAdd{l, int8(sl.Level)})
				}
			}
			if len(sd.add) > 0 {
				decos = append(decos, sd)
			}
		}
		c.prepare(decos)
		s.sides[side] = c
	}
}

func toSet(ids []int) map[int]bool {
	m := make(map[int]bool, len(ids))
	for _, id := range ids {
		m[id] = true
	}
	return m
}

// transcendSlots applies 极限强化: rarity 5 armor gains +1 on its first three
// slots, rarity 6 on its first two (empty slots become level 1), capped at 3.
func transcendSlots(slots []int, rarity int) []int {
	n := 0
	switch rarity {
	case 5:
		n = 3
	case 6:
		n = 2
	}
	if n == 0 {
		return slots
	}
	out := make([]int, 3)
	copy(out, slots)
	for i := range n {
		out[i] = min(3, out[i]+1)
	}
	return out
}

func (s *searcher) buildParts(req *Request) error {
	names, cands, err := s.collect(req)
	if err != nil {
		return err
	}
	for i, cl := range cands {
		s.parts = append(s.parts, &part{name: names[i], classes: s.classify(cl)})
	}
	// Few-choice parts first so parallel tasks split on the wider ones.
	sort.SliceStable(s.parts, func(a, b int) bool { return len(s.parts[a].classes) < len(s.parts[b].classes) })
	return nil
}

// collect gathers the candidate items for each part: the weapon, the armor
// parts, then the charm.
func (s *searcher) collect(req *Request) (names []string, cands [][]*candidate, err error) {
	names = append(names, "weapon")
	cands = append(cands, s.collectWeapons(req))
	for _, p := range game.Parts {
		as := s.collectArmor(req, p)
		if len(as) == 0 {
			return nil, nil, errors.New(ErrNoArmor + p)
		}
		names = append(names, p)
		cands = append(cands, as)
	}
	names = append(names, "charm")
	cands = append(cands, s.collectCharms(req))
	return names, cands, nil
}

// collectWeapons returns the requested weapons, or a placeholder for none.
func (s *searcher) collectWeapons(req *Request) []*candidate {
	d := s.data
	var ws []*candidate
	for _, w := range req.Weapons {
		if w.ID > 0 {
			dw := d.WeaponByID[w.ID]
			if dw == nil {
				continue
			}
			ws = append(ws, &candidate{source: "weapon", part: "weapon", id: dw.ID, name: dw.Name, rarity: dw.Rarity,
				def: dw.Defense, wslots: dw.Slots, skills: dw.Skills})
		} else {
			ws = append(ws, &candidate{source: "customWeapon", part: "weapon", key: w.Key, name: w.Name,
				wslots: cleanSlots(w.Slots), skills: w.Skills, setSkls: w.SetSkills})
		}
	}
	if len(ws) == 0 {
		ws = append(ws, &candidate{source: "none", part: "weapon"})
	}
	return ws
}

// collectArmor returns the usable armor for part p.
func (s *searcher) collectArmor(req *Request, p string) []*candidate {
	exclA := toSet(req.ExcludeArmor)
	pin := req.Pinned[p]
	var as []*candidate
	for _, a := range s.data.Armor {
		if a.Part != p || exclA[a.ID] || (pin != 0 && a.ID != pin) || (pin == 0 && a.Rarity < req.MinRarity) {
			continue
		}
		slots := a.Slots
		if req.Transcend {
			slots = cleanSlots(transcendSlots(slots, a.Rarity))
		}
		as = append(as, &candidate{source: "armor", part: p, id: a.ID, name: a.Name, rarity: a.Rarity,
			def: a.Defense, res: a.Res, aslots: slots, skills: a.Skills, setSkls: a.SetSkills})
	}
	return as
}

// collectCharms returns the owned and custom charms, or a placeholder for none.
func (s *searcher) collectCharms(req *Request) []*candidate {
	d := s.data
	var cs []*candidate
	if req.UseCharms {
		exclC := toSet(req.ExcludeCharms)
		for _, c := range d.Charms {
			if exclC[c.ID] {
				continue
			}
			cs = append(cs, &candidate{source: "charm", part: "charm", id: c.ID, name: c.Name, rarity: c.Rarity, skills: c.Skills})
		}
	}
	for _, c := range req.CustomCharms {
		cs = append(cs, &candidate{source: "customCharm", part: "charm", key: c.Key, name: c.Name,
			skills: c.Skills, aslots: cleanSlots(c.Slots), wslots: cleanSlots(c.WeaponSlots)})
	}
	if len(cs) == 0 {
		cs = append(cs, &candidate{source: "none", part: "charm"})
	}
	return cs
}

// cleanSlots sorts slot levels in descending order, dropping empty slots and
// keeping at most maxPieceSlots of the largest.
func cleanSlots(s []int) []int {
	out := make([]int, 0, len(s))
	for _, v := range s {
		if v > 0 {
			out = append(out, min(v, maxSlot))
		}
	}
	sort.Sort(sort.Reverse(sort.IntSlice(out)))
	return out[:min(len(out), maxPieceSlots)]
}

// classify groups candidates with identical relevant signatures and drops
// classes dominated by another class.
func (s *searcher) classify(cands []*candidate) []*class {
	byKey := map[string]*class{}
	var order []string
	for _, c := range cands {
		cl, k := s.newClass(c)
		if ex, ok := byKey[k]; ok {
			ex.members = append(ex.members, c)
			continue
		}
		byKey[k] = cl
		order = append(order, k)
	}
	all := make([]*class, 0, len(order))
	for _, k := range order {
		cl := byKey[k]
		sort.SliceStable(cl.members, func(a, b int) bool {
			ma, mb := cl.members[a], cl.members[b]
			if ma.def != mb.def {
				return ma.def > mb.def
			}
			return ma.rarity > mb.rarity
		})
		all = append(all, cl)
	}
	var out []*class
	for i, a := range all {
		dominated := false
		for j, b := range all {
			if i != j && s.dominates(b, a) {
				dominated = true
				break
			}
		}
		if !dominated {
			out = append(out, a)
		}
	}
	sort.SliceStable(out, func(a, b int) bool { return s.heuristic(out[a]) > s.heuristic(out[b]) })
	return out
}

// newClass builds the single-member class of a candidate and its signature key.
func (s *searcher) newClass(c *candidate) (*class, string) {
	cl := &class{sk: make([]int8, len(s.rel)), members: []*candidate{c}}
	for _, sl := range c.skills {
		if i, ok := s.relIdx[sl.Skill]; ok && !s.rel[i].sk.IsSet() {
			// Custom items carry user-entered levels; clamping first keeps int8 sums in range.
			cap := s.rel[i].cap
			cl.sk[i] = min(cap, cl.sk[i]+int8(min(max(sl.Level, 0), int(cap))))
		}
	}
	for _, id := range c.setSkls {
		if i, ok := s.relIdx[id]; ok && s.rel[i].sk.IsSet() {
			cl.sk[i] = min(s.rel[i].cap, cl.sk[i]+1)
		}
	}
	for _, v := range c.aslots {
		for k := 1; k <= v; k++ {
			cl.ca[k]++
		}
	}
	for _, v := range c.wslots {
		for k := 1; k <= v; k++ {
			cl.cw[k]++
		}
	}
	if s.useDef {
		cl.def = int32(c.def)
	}
	for e := range 5 {
		if s.useRes[e] || s.useResTotal {
			cl.res[e] = int32(c.res[e])
		}
	}
	key := make([]byte, 0, 64)
	num := func(n int64) { key = strconv.AppendInt(append(key, ' '), n, 10) }
	for _, v := range cl.sk {
		num(int64(v))
	}
	key = append(key, '|')
	for k := range cl.ca {
		num(int64(cl.ca[k]))
		num(int64(cl.cw[k]))
	}
	num(int64(cl.def))
	if s.useResTotal {
		num(int64(cl.res[0] + cl.res[1] + cl.res[2] + cl.res[3] + cl.res[4]))
	}
	for e := range 5 {
		if s.useRes[e] {
			num(int64(cl.res[e]))
		}
	}
	return cl, string(key)
}

// dominates reports whether a is at least as good as b in every respect.
// Classes are unique by signature, so this implies strict dominance.
func (s *searcher) dominates(a, b *class) bool {
	for i := range a.sk {
		if a.sk[i] < b.sk[i] {
			return false
		}
	}
	for k := 1; k <= maxSlot; k++ {
		if a.ca[k] < b.ca[k] || a.cw[k] < b.cw[k] {
			return false
		}
	}
	if a.def < b.def {
		return false
	}
	var ta, tb int32
	for e := range 5 {
		ta += a.res[e]
		tb += b.res[e]
		if s.useRes[e] && a.res[e] < b.res[e] {
			return false
		}
	}
	return !s.useResTotal || ta >= tb
}

func (s *searcher) heuristic(c *class) float64 {
	h := 0.0
	for i, v := range c.sk {
		w := 1.0
		if s.rel[i].min > 0 {
			w = 3
		}
		h += w * float64(v) / float64(s.rel[i].cap)
	}
	for k := 1; k <= maxSlot; k++ {
		h += 0.15 * float64(c.ca[k]+c.cw[k])
	}
	return h + float64(c.def)/1000
}

// buildEquivalents selects required armor skills for the slot-equivalent bound:
// one armor level of such a skill saves at most one decoration of its size.
func (s *searcher) buildEquivalents() {
	s.eqSkills = [maxSlot + 1][]int{}
	c := s.sides[sideArm]
	for l, gi := range c.rel {
		if c.minLvl[l] == 0 || len(c.bySkill[l]) == 0 {
			continue
		}
		size, ok := int8(maxSlot), true
		for _, di := range c.bySkill[l] {
			d := c.decos[di]
			ok = ok && len(d.add) == 1 && d.add[0].lvl == 1
			size = min(size, d.size)
		}
		if ok {
			for k := 1; k <= int(size); k++ {
				s.eqSkills[k] = append(s.eqSkills[k], gi)
			}
		}
	}
}

func (s *searcher) buildSuffix() {
	s.buildEquivalents()
	P, R := len(s.parts), len(s.rel)
	s.sufEq = make([][maxSlot + 1]int16, P+1)
	for d := P - 1; d >= 0; d-- {
		s.sufEq[d] = s.sufEq[d+1]
		for k := 1; k <= maxSlot; k++ {
			best := int16(0)
			for _, c := range s.parts[d].classes {
				e := int16(c.ca[k])
				for _, gi := range s.eqSkills[k] {
					e += int16(min(c.sk[gi], s.rel[gi].min))
				}
				best = max(best, e)
			}
			s.sufEq[d][k] += best
		}
	}
	s.sufSk = make([][]int16, P+1)
	s.sufCA = make([][maxSlot + 1]int16, P+1)
	s.sufCW = make([][maxSlot + 1]int16, P+1)
	s.sufDef = make([]int32, P+1)
	s.sufRes = make([][5]int32, P+1)
	s.sufSk[P] = make([]int16, R)
	for d := P - 1; d >= 0; d-- {
		s.sufSk[d] = slices.Clone(s.sufSk[d+1])
		s.sufCA[d], s.sufCW[d], s.sufDef[d], s.sufRes[d] = s.sufCA[d+1], s.sufCW[d+1], s.sufDef[d+1], s.sufRes[d+1]
		var mSk = make([]int8, R)
		var mCA, mCW [maxSlot + 1]int8
		var mDef int32 = -1 << 30
		var mRes [5]int32
		for e := range 5 {
			mRes[e] = -1 << 30
		}
		for _, c := range s.parts[d].classes {
			for i := range R {
				mSk[i] = max(mSk[i], c.sk[i])
			}
			for k := 1; k <= maxSlot; k++ {
				mCA[k] = max(mCA[k], c.ca[k])
				mCW[k] = max(mCW[k], c.cw[k])
			}
			mDef = max(mDef, c.def)
			for e := range 5 {
				mRes[e] = max(mRes[e], c.res[e])
			}
		}
		for i := range R {
			s.sufSk[d][i] += int16(mSk[i])
		}
		for k := 1; k <= maxSlot; k++ {
			s.sufCA[d][k] += int16(mCA[k])
			s.sufCW[d][k] += int16(mCW[k])
		}
		s.sufDef[d] += mDef
		for e := range 5 {
			s.sufRes[d][e] += mRes[e]
		}
	}
}

// worker holds per-goroutine search state.
type worker struct {
	s       *searcher
	memo    [2]*sideMemo
	tot     []int16
	ca      [maxSlot + 1]int16
	cw      [maxSlot + 1]int16
	def     int32
	res     [5]int32
	pick    []int
	have    [2][]int8
	sr      [2]*sideRes
	score   []int32
	tmpSk   []int16
	nodes   int64 // flushed to the searcher every 4096 nodes
	stopped bool
}

func (s *searcher) newWorker() *worker {
	w := &worker{s: s, tot: make([]int16, len(s.rel)), pick: make([]int, len(s.parts)),
		score: make([]int32, len(s.comps)), tmpSk: make([]int16, len(s.rel))}
	for i := range 2 {
		w.memo[i] = newSideMemo()
		w.have[i] = make([]int8, len(s.sides[i].rel))
	}
	return w
}

func (w *worker) apply(c *class, sign int16) {
	for i, v := range c.sk {
		w.tot[i] += sign * int16(v)
	}
	for k := 1; k <= maxSlot; k++ {
		w.ca[k] += sign * int16(c.ca[k])
		w.cw[k] += sign * int16(c.cw[k])
	}
	w.def += int32(sign) * c.def
	for e := range 5 {
		w.res[e] += int32(sign) * c.res[e]
	}
}

func countsFromCum(cum *[maxSlot + 1]int16) slotCounts {
	var n slotCounts
	for k := 1; k <= maxSlot; k++ {
		next := int16(0)
		if k < maxSlot {
			next = cum[k+1]
		}
		n[k] = int8(min(cum[k]-next, 127))
	}
	return n
}

// eval scores the current partial build optimistically, assuming every
// remaining part (from depth d) contributes its best value in each dimension.
// At d == len(parts) the result is exact. It returns false if infeasible.
func (w *worker) eval(d int) bool {
	s := w.s
	for k := 1; k <= maxSlot; k++ {
		short := int16(0)
		for _, gi := range s.eqSkills[k] {
			m := int16(s.rel[gi].min)
			short += m - min(w.tot[gi], m)
		}
		if short > w.ca[k]+s.sufEq[d][k] {
			return false
		}
	}
	sk := w.tmpSk
	for i := range sk {
		sk[i] = min(w.tot[i]+s.sufSk[d][i], int16(s.rel[i].cap))
	}
	for i, r := range s.rel {
		if r.side == sideNone && s.level(i, sk[i]) < int(r.min) {
			return false
		}
	}
	var sr [2]*sideRes
	for side := range 2 {
		c := s.sides[side]
		for l, gi := range c.rel {
			w.have[side][l] = int8(sk[gi])
		}
		var cum [maxSlot + 1]int16
		for k := 1; k <= maxSlot; k++ {
			if side == sideArm {
				cum[k] = w.ca[k] + s.sufCA[d][k]
			} else {
				cum[k] = w.cw[k] + s.sufCW[d][k]
			}
		}
		sr[side] = c.optimize(w.memo[side], w.have[side], countsFromCum(&cum))
		if !sr[side].ok {
			return false
		}
	}
	w.sr = sr
	for i, c := range s.comps {
		var v int32
		switch c.kind {
		case compSkill:
			r := s.rel[c.idx]
			if r.side == sideNone {
				v = int32(s.level(c.idx, sk[c.idx]))
			} else {
				v = int32(sr[r.side].level[r.local])
			}
			v = min(v, int32(c.cap))
		case compFreeA:
			v = int32(sr[sideArm].free[c.idx])
		case compFreeW:
			v = int32(sr[sideWpn].free[c.idx])
		case compDef:
			v = w.def + s.sufDef[d]
		case compRes:
			v = w.res[c.idx] + s.sufRes[d][c.idx]
		case compResTotal:
			for e := range 5 {
				v += w.res[e] + s.sufRes[d][e]
			}
		}
		w.score[i] = v
	}
	return true
}

// level converts a capped total into a skill level.
func (s *searcher) level(i int, v int16) int {
	r := s.rel[i]
	if r.sk.IsSet() {
		return r.sk.LevelForPieces(int(v))
	}
	return int(v)
}

func cmpScore(a, b []int32) int {
	for i := range a {
		if a[i] != b[i] {
			if a[i] < b[i] {
				return -1
			}
			return 1
		}
	}
	return 0
}

// promising reports whether the current (optimistic) score could enter the top list.
func (w *worker) promising() bool {
	wp := w.s.worst.Load()
	return wp == nil || cmpScore(w.score, *wp) > 0
}

func (w *worker) dfs(d int) {
	s := w.s
	w.nodes++
	if w.nodes&4095 == 0 {
		s.nodes.Add(4096)
		w.stopped = s.stop.Load()
	}
	if w.stopped {
		return
	}
	if !w.eval(d) || !w.promising() {
		return
	}
	if d == len(s.parts) {
		s.leaves.Add(1)
		s.insert(w.score, w.pick)
		return
	}
	for ci, c := range s.parts[d].classes {
		if w.stopped {
			return
		}
		w.pick[d] = ci
		w.apply(c, 1)
		w.dfs(d + 1)
		w.apply(c, -1)
	}
	if d%2 == 0 {
		w.memo[0].trim()
		w.memo[1].trim()
	}
}

func (s *searcher) insert(score []int32, pick []int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.best) >= s.maxN && cmpScore(score, s.best[len(s.best)-1].score) <= 0 {
		return
	}
	f := found{score: slices.Clone(score), pick: slices.Clone(pick)}
	i := sort.Search(len(s.best), func(i int) bool { return cmpScore(s.best[i].score, score) < 0 })
	s.best = slices.Insert(s.best, i, f)
	if len(s.best) > s.maxN {
		s.best = s.best[:s.maxN]
	}
	if len(s.best) == s.maxN {
		w := s.best[len(s.best)-1].score
		s.worst.Store(&w)
	}
}

func (s *searcher) run(ctx context.Context, progress Progress) {
	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-ctx.Done():
			s.stop.Store(true)
		case <-done:
		}
	}()

	// Enumerate enough leading parts to keep every core busy.
	depth, width := 0, 1
	for depth < len(s.parts)-1 && width < 64*runtime.NumCPU() {
		width *= len(s.parts[depth].classes)
		depth++
	}
	var tasks [][]int
	var gen func(d int, cur []int)
	gen = func(d int, cur []int) {
		if d == depth {
			tasks = append(tasks, slices.Clone(cur))
			return
		}
		for i := range s.parts[d].classes {
			gen(d+1, append(cur, i))
		}
	}
	gen(0, nil)

	var completed atomic.Int64

	ch := make(chan []int)
	var wg sync.WaitGroup
	for range runtime.NumCPU() {
		wg.Add(1)
		go func() {
			defer wg.Done()
			w := s.newWorker()
			for t := range ch {
				// Prune the task prefix level by level, as dfs would.
				applied, ok := 0, true
				for d, ci := range t {
					w.pick[d] = ci
					w.apply(s.parts[d].classes[ci], 1)
					applied++
					if !w.eval(d+1) || !w.promising() {
						ok = false
						break
					}
				}
				if ok {
					w.dfs(depth)
				}
				for d := range applied {
					w.apply(s.parts[d].classes[t[d]], -1)
				}
				completed.Add(1)
			}
			s.nodes.Add(w.nodes & 4095)
		}()
	}
	// Progress is reported from the feeding loop rather than a timer, which cannot
	// fire while the solver runs synchronously inside WebAssembly.
	last := time.Now()
	for _, t := range tasks {
		if s.stop.Load() {
			break
		}
		ch <- t
		if progress != nil && time.Since(last) >= 150*time.Millisecond {
			progress(int(completed.Load()), len(tasks))
			last = time.Now()
		}
	}
	close(ch)
	wg.Wait()
	if progress != nil {
		progress(int(completed.Load()), len(tasks))
	}
}

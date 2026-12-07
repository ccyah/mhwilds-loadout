package solver

import (
	"slices"
	"sort"
)

// maxSlot is the largest decoration slot level supported.
const maxSlot = 3

// maxPieceSlots is the most slots one item has.
const maxPieceSlots = 3

// slotCounts holds the number of slots per level; index 0 is unused.
type slotCounts [maxSlot + 1]int8

// A side is one independent decoration pool: armor decorations go into armor
// slots, weapon decorations into weapon slots, and no skill is shared between them.
type sideCfg struct {
	rel      []int  // global relevant-skill index per local skill
	target   []int8 // per local skill
	minLvl   []int8 // hard-constraint level per local skill, 0 if none
	dfsOrder []int  // local skills ordered hardest-to-fill first
	decos    []sideDeco
	bySkill  [][]int // per local skill: decorations providing it
	maxLvl   []int8
	comps    []sideComp
	limited  []int // decorations with a limit, as indices into decos
}

type sideDeco struct {
	id    int
	size  int8
	add   []skillAdd
	limit int8 // number owned, or 0 if unlimited
}

// maxLimit caps decoration limits: no side has more slots than this, and
// remaining counts must fit the memo key's 5-bit fields.
const maxLimit = 31

type skillAdd struct {
	local int
	lvl   int8
}

// sideComp is one lexicographic objective component handled by a side:
// either maximize an optional skill's level or keep slots free.
type sideComp struct {
	free  bool
	local int
	cap   int8
}

// sideRes is the lexicographically best decoration outcome for one side.
type sideRes struct {
	ok    bool
	level []int8 // final level per local skill (capped at target)
	free  slotCounts
}

// sideMemo caches side results per worker. Keys are packed into a uint64 when
// they fit, which is much faster than hashing strings.
type sideMemo struct {
	feasP map[uint64]bool
	feasS map[string]bool
	optP  map[uint64]*sideRes
	optS  map[string]*sideRes
	buf   []byte
	left  []int8 // remaining count per limited decoration during search
}

func newSideMemo() *sideMemo {
	return &sideMemo{feasP: map[uint64]bool{}, feasS: map[string]bool{}, optP: map[uint64]*sideRes{}, optS: map[string]*sideRes{}}
}

const memoLimit = 1 << 21

func (m *sideMemo) trim() {
	for _, n := range []int{len(m.feasP), len(m.feasS), len(m.optP), len(m.optS)} {
		if n > memoLimit {
			clear(m.feasP)
			clear(m.feasS)
			clear(m.optP)
			clear(m.optS)
			return
		}
	}
}

// memoKey identifies a (levels, slots) pair, plus the remaining decoration
// counts when withLeft is set; s is set only when the key does not pack.
type memoKey struct {
	p uint64
	s string
}

func (c *sideCfg) memoKey(m *sideMemo, v []int8, n slotCounts, withLeft bool) memoKey {
	bits := 3*len(v) + 5*maxSlot
	if withLeft {
		bits += 5 * len(c.limited)
	}
	if bits <= 64 {
		var k uint64
		ok := true
		for _, x := range v {
			ok = ok && x >= 0 && x < 8
			k = k<<3 | uint64(x&7)
		}
		for s := 1; s <= maxSlot; s++ {
			ok = ok && n[s] >= 0 && n[s] < 32
			k = k<<5 | uint64(n[s]&31)
		}
		if withLeft {
			for i := range c.limited {
				k = k<<5 | uint64(m.left[i]&31)
			}
		}
		if ok {
			return memoKey{p: k}
		}
	}
	return memoKey{s: string(c.key(m, v, n, withLeft))}
}

func (m *sideMemo) getFeas(k memoKey) (bool, bool) {
	if k.s == "" {
		r, ok := m.feasP[k.p]
		return r, ok
	}
	r, ok := m.feasS[k.s]
	return r, ok
}

func (m *sideMemo) putFeas(k memoKey, v bool) {
	if k.s == "" {
		m.feasP[k.p] = v
	} else {
		m.feasS[k.s] = v
	}
}

func (m *sideMemo) getOpt(k memoKey) (*sideRes, bool) {
	if k.s == "" {
		r, ok := m.optP[k.p]
		return r, ok
	}
	r, ok := m.optS[k.s]
	return r, ok
}

func (m *sideMemo) putOpt(k memoKey, v *sideRes) {
	if k.s == "" {
		m.optP[k.p] = v
	} else {
		m.optS[k.s] = v
	}
}

func (c *sideCfg) key(m *sideMemo, v []int8, n slotCounts, withLeft bool) []byte {
	b := m.buf[:0]
	for _, x := range v {
		b = append(b, byte(x))
	}
	for k := 1; k <= maxSlot; k++ {
		b = append(b, byte(n[k]))
	}
	if withLeft {
		for i := range c.limited {
			b = append(b, byte(m.left[i]))
		}
	}
	m.buf = b
	return b
}

// prepare filters, caps and prunes dominated decorations, then indexes them by skill.
func (c *sideCfg) prepare(all []sideDeco) {
	L := len(c.rel)
	capped := make([]sideDeco, 0, len(all))
	for _, d := range all {
		var add []skillAdd
		for _, a := range d.add {
			add = append(add, skillAdd{a.local, min(a.lvl, c.target[a.local])})
		}
		if len(add) > 0 {
			capped = append(capped, sideDeco{d.id, d.size, add, min(d.limit, maxLimit)})
		}
	}
	vec := func(d sideDeco) []int8 {
		v := make([]int8, L)
		for _, a := range d.add {
			v[a.local] += a.lvl
		}
		return v
	}
	keep := make([]bool, len(capped))
	for i := range capped {
		keep[i] = true
		vi := vec(capped[i])
		for j := range capped {
			// Only an unlimited decoration can stand in for every use of another.
			if i == j || capped[j].size > capped[i].size || capped[j].limit > 0 {
				continue
			}
			vj := vec(capped[j])
			ge, eq := true, capped[j].size == capped[i].size
			for k := range L {
				if vj[k] < vi[k] {
					ge = false
					break
				}
				if vj[k] != vi[k] {
					eq = false
				}
			}
			// Among identical decorations keep the one with the lower index.
			if ge && (!eq || j < i) {
				keep[i] = false
				break
			}
		}
	}
	c.decos = c.decos[:0]
	c.limited = c.limited[:0]
	for i, d := range capped {
		if keep[i] {
			if d.limit > 0 {
				c.limited = append(c.limited, len(c.decos))
			}
			c.decos = append(c.decos, d)
		}
	}
	c.bySkill = make([][]int, L)
	c.maxLvl = make([]int8, L)
	minSize := make([]int8, L)
	for i := range minSize {
		minSize[i] = maxSlot + 1
	}
	for i, d := range c.decos {
		for _, a := range d.add {
			c.bySkill[a.local] = append(c.bySkill[a.local], i)
			c.maxLvl[a.local] = max(c.maxLvl[a.local], a.lvl)
			minSize[a.local] = min(minSize[a.local], d.size)
		}
	}
	for l := range L {
		bs := c.bySkill[l]
		sort.SliceStable(bs, func(a, b int) bool {
			da, db := c.decos[bs[a]], c.decos[bs[b]]
			if da.size != db.size {
				return da.size < db.size
			}
			return lvlOf(da, l) > lvlOf(db, l)
		})
	}
	c.dfsOrder = make([]int, L)
	for i := range c.dfsOrder {
		c.dfsOrder[i] = i
	}
	sort.SliceStable(c.dfsOrder, func(a, b int) bool {
		la, lb := c.dfsOrder[a], c.dfsOrder[b]
		if minSize[la] != minSize[lb] {
			return minSize[la] > minSize[lb]
		}
		return len(c.bySkill[la]) < len(c.bySkill[lb])
	})
}

func lvlOf(d sideDeco, local int) int8 {
	for _, a := range d.add {
		if a.local == local {
			return a.lvl
		}
	}
	return 0
}

// feasible reports whether decorations can cover need using the given slots.
// Placing each decoration into the smallest slot that fits is optimal, so the
// search only branches on which decoration covers the hardest unmet skill.
func (c *sideCfg) feasible(m *sideMemo, need []int8, n slotCounts) bool {
	return c.search(m, need, n, nil)
}

// initLeft resets the remaining decoration counts to the limits.
func (c *sideCfg) initLeft(m *sideMemo) {
	m.left = m.left[:0]
	for _, di := range c.limited {
		m.left = append(m.left, c.decos[di].limit)
	}
}

// limitSlot returns the position of decoration di in c.limited, or -1.
func (c *sideCfg) limitSlot(di int) int {
	if c.decos[di].limit == 0 {
		return -1
	}
	i, _ := slices.BinarySearch(c.limited, di)
	return i
}

func (c *sideCfg) search(m *sideMemo, need []int8, n slotCounts, path *[]int) bool {
	first := -1
	for _, l := range c.dfsOrder {
		if need[l] > 0 {
			first = l
			break
		}
	}
	if first < 0 {
		return true
	}
	total := 0
	for k := 1; k <= maxSlot; k++ {
		total += int(n[k])
	}
	for l, v := range need {
		if v > 0 && (c.maxLvl[l] == 0 || int(v) > total*int(c.maxLvl[l])) {
			return false
		}
	}
	k := c.memoKey(m, need, n, true)
	if r, ok := m.getFeas(k); ok && (path == nil || !r) {
		return r
	}
	next := make([]int8, len(need))
	for _, di := range c.bySkill[first] {
		d := c.decos[di]
		slot := -1
		for s := int(d.size); s <= maxSlot; s++ {
			if n[s] > 0 {
				slot = s
				break
			}
		}
		if slot < 0 {
			continue
		}
		li := c.limitSlot(di)
		if li >= 0 && m.left[li] == 0 {
			continue
		}
		copy(next, need)
		for _, a := range d.add {
			next[a.local] = max(0, next[a.local]-a.lvl)
		}
		n2 := n
		n2[slot]--
		if li >= 0 {
			m.left[li]--
		}
		found := c.search(m, next, n2, path)
		if li >= 0 {
			m.left[li]++
		}
		if found {
			m.putFeas(k, true)
			if path != nil {
				*path = append(*path, di)
			}
			return true
		}
	}
	m.putFeas(k, false)
	return false
}

// optimize returns the lexicographically best outcome for the side given item
// skill levels (capped at target) and slot counts.
func (c *sideCfg) optimize(m *sideMemo, have []int8, n slotCounts) *sideRes {
	if len(m.left) != len(c.limited) {
		c.initLeft(m)
	}
	key := c.memoKey(m, have, n, false)
	if r, ok := m.getOpt(key); ok {
		return r
	}
	L := len(c.rel)
	need := make([]int8, L)
	for l := range L {
		need[l] = max(0, c.minLvl[l]-have[l])
	}
	res := &sideRes{}
	if !c.feasible(m, need, n) {
		m.putOpt(key, res)
		return res
	}
	res.ok = true
	avail := n
	for _, cp := range c.comps {
		if cp.free {
			for s := maxSlot; s >= 1; s-- {
				for avail[s] > 0 {
					avail[s]--
					if !c.feasible(m, need, avail) {
						avail[s]++
						break
					}
					res.free[s]++
				}
			}
			continue
		}
		l := cp.local
		for have[l]+need[l] < cp.cap {
			need[l]++
			if !c.feasible(m, need, avail) {
				need[l]--
				break
			}
		}
	}
	res.level = make([]int8, L)
	for l := range L {
		res.level[l] = min(c.target[l], have[l]+need[l])
	}
	m.putOpt(key, res)
	return res
}

// decorations returns one decoration multiset (as indices into c.decos)
// realizing res for the given item levels and slots.
func (c *sideCfg) decorations(m *sideMemo, have []int8, n slotCounts, res *sideRes) []int {
	need := make([]int8, len(c.rel))
	for l := range need {
		need[l] = max(0, res.level[l]-have[l])
	}
	for s := 1; s <= maxSlot; s++ {
		n[s] -= res.free[s]
	}
	if len(m.left) != len(c.limited) {
		c.initLeft(m)
	}
	var path []int
	c.search(m, need, n, &path)
	return path
}

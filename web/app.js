// Front end. UI text goes through tr (i18n.js), keyed by the Simplified Chinese
// source string.
//
// Pages: search (query → live results → build detail), saved builds, and
// inventory (settings that rarely change between searches).

const PART_NAMES = { weapon: tr("武器"), head: tr("头部"), chest: tr("躯干"), arms: tr("腕部"), waist: tr("腰部"), legs: tr("腿部"), charm: tr("护石") };
const ARMOR_PARTS = ["head", "chest", "arms", "waist", "legs"];
const KIND_NAMES = { armor: tr("防具技能"), weapon: tr("武器技能"), set: tr("系列技能"), group: tr("组合技能") };
const WEAPON_KINDS = {
  "great-sword": tr("大剑"), "long-sword": tr("太刀"), "sword-shield": tr("片手剑"), "dual-blades": tr("双剑"),
  "hammer": tr("大锤"), "hunting-horn": tr("狩猎笛"), "lance": tr("长枪"), "gunlance": tr("铳枪"),
  "switch-axe": tr("斩击斧"), "charge-blade": tr("盾斧"), "insect-glaive": tr("操虫棍"),
  "light-bowgun": tr("轻弩"), "heavy-bowgun": tr("重弩"), "bow": tr("弓"),
};
const ELEMENT_NAMES = { fire: tr("火"), water: tr("水"), thunder: tr("雷"), ice: tr("冰"), dragon: tr("龙"), poison: tr("毒"), paralysis: tr("麻痹"), sleep: tr("睡眠"), blast: tr("爆破") };
const RES_NAMES = [tr("火"), tr("水"), tr("雷"), tr("冰"), tr("龙")];
const CRITERIA = {
  skills: { title: tr("追加技能"), sub: tr("按技能列表顺序，依次尽量提高未锁定的等级"), fixed: true },
  armor_free: { title: tr("防具空孔"), sub: tr("保留更多空孔：3级 > 2级 > 1级") },
  weapon_free: { title: tr("武器空孔"), sub: tr("保留更多武器空孔（含护石武器孔）") },
  defense: { title: tr("防御力"), sub: tr("防具满强化防御 + 武器防御加成") },
  res_total: { title: tr("总耐性"), sub: tr("五属性耐性合计") },
  res_fire: { title: tr("火耐性"), sub: tr("火属性耐性合计") },
  res_water: { title: tr("水耐性"), sub: tr("水属性耐性合计") },
  res_thunder: { title: tr("雷耐性"), sub: tr("雷属性耐性合计") },
  res_ice: { title: tr("冰耐性"), sub: tr("冰属性耐性合计") },
  res_dragon: { title: tr("龙耐性"), sub: tr("龙属性耐性合计") },
};

// Replaced with a content hash when building the static site.
const BUILD = "__BUILD__";
// The static site is stamped with a build hash; the local server is not.
const HOSTED = !BUILD.startsWith("__");
const LS_KEY = "mhwilds-loadout";
// GitHub repository (owner/name), filled in when building the static site.
const REPO = "__REPO__";
const REPO_URL = /^[\w.-]+\/[\w.-]+$/.test(REPO) ? `https://github.com/${REPO}` : "";

const DEFAULT_FORM = {
  skills: [],
  criteria: ["skills", "armor_free", "weapon_free", "defense"],
  weapons: [],
  useCharms: true,
  pinned: {},
  excludeArmor: [],
  excludeDecos: [],
  decoCounts: {}, // decoration id -> number owned; absent means enough
  excludeCharms: [],
  transcend: true, // most users are at the end game
  minRarity: 0,
  maxResults: 30,
};

let D; // game data
const M = { skill: new Map(), armor: new Map(), deco: new Map(), charm: new Map(), weapon: new Map() };
let U = {}; // persisted user state
const R = {
  page: "search",
  result: null, // last finished search
  targets: [], // skill targets the result was computed for
  running: false, slow: false, done: 0, total: 0, seq: 0, error: "",
  active: 0, // selected build index in result
  savedActive: null, // selected saved build id
  detailTab: "equip",
};

// ---------- helpers ----------

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "class") el.className = v;
    else if (k === "value" || k === "checked") el[k] = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), 2200);
}

// store keeps user state in data/user.json when served by the local server,
// otherwise in the browser's localStorage.
const store = {
  server: false,
  async load() {
    if (!HOSTED) try {
      const r = await fetch("api/user");
      if (r.ok && (r.headers.get("Content-Type") || "").includes("json")) {
        this.server = true;
        return await r.json();
      }
    } catch {}
    try { return JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch { return {}; }
  },
  save(u) {
    if (this.server) {
      fetch("api/user", { method: "PUT", body: JSON.stringify(u) })
        .then((r) => { if (!r.ok) throw new Error(r.statusText); })
        .catch(() => toast(tr("保存失败")));
      return;
    }
    try { localStorage.setItem(LS_KEY, JSON.stringify(u)); } catch { toast(tr("保存失败：浏览器存储不可用")); }
  },
};

let saveTimer;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store.save(U), 300);
}

// changed persists state, re-renders and re-runs the search.
function changed() {
  persist();
  render();
  scheduleSearch();
}

const F = () => U.form;
const uid = () => Math.random().toString(36).slice(2, 10);
const skillName = (id) => M.skill.get(id)?.name ?? `#${id}`;
// nameLv joins a name and a level: "看破5" in Chinese, "Critical Eye 5" otherwise.
const nameLv = (name, lv) => (LANG.startsWith("zh") ? `${name}${lv}` : `${name} ${lv}`);

// pieceName names a build piece in the current language; only custom pieces
// use the name stored with the build.
function pieceName(p) {
  const m = { armor: M.armor, charm: M.charm, weapon: M.weapon }[p.source];
  if (m) return m.get(p.id)?.name ?? tr("（未知装备）");
  if (p.source === "customWeapon") return p.name || tr("自定义武器");
  if (p.source === "customCharm") return p.name || tr("自定义护石");
  return p.part === "weapon" ? tr("无武器") : tr("无护石");
}

// errorText translates solver error codes.
function errorText(e) {
  if (e === "no-skills") return tr("请至少选择一个技能");
  if (e?.startsWith("no-armor:")) return tr("{part}部位没有可用装备", { part: PART_NAMES[e.slice(9)] ?? e.slice(9) });
  return e;
}
const isSetSkill = (sk) => sk.kind === "set" || sk.kind === "group";
const piecesFor = (sk, level) => sk.ranks.find((r) => r.level === level)?.pieces ?? 0;
const rarityClass = (r) => (r ? `r${Math.min(8, r)}` : "");

// reqLevel is the level a skill must reach (0 if optional); an unset min
// means the whole target level is required.
function reqLevel(t) {
  if (!t.required) return 0;
  return t.min > 0 && t.min < t.level ? t.min : t.level;
}

function reqLabel(t) {
  const r = reqLevel(t);
  if (!r) return tr("追加");
  return r < t.level ? tr("必须≥{r}", { r }) : tr("必须");
}

function matches(q, ...names) {
  if (!q) return true;
  q = q.trim().toLowerCase();
  return names.some((n) => n && n.toLowerCase().includes(q));
}

function slotIcon(size, weapon = false, filled = false) {
  return h("span", { class: `slot l${size}${weapon ? " w" : ""}${filled ? " filled" : ""}` }, h("span", null, size));
}

function slotIcons(slots, weapon = false) {
  return h("span", { class: "slots" }, (slots || []).map((s) => slotIcon(s, weapon)));
}

const skillsText = (skills) => (skills || []).map((s) => nameLv(skillName(s.skill), s.level)).join(" ");
const setSkillsText = (ids) => (ids || []).map(skillName).join(" ");
// allSkillsText lists a piece's skills, then its set and group skills.
const allSkillsText = (x) => [skillsText(x.skills), setSkillsText(x.setSkills)].filter(Boolean).join("  ");

function rankDesc(id, level) {
  const sk = M.skill.get(id);
  if (!sk) return "";
  const r = sk.ranks.find((r) => r.level === level);
  return [sk.desc, r ? `Lv${level}${r.name ? " " + r.name : ""}${tr("：")}${r.desc}` : ""].filter(Boolean).join("\n");
}

function freeSlotsCell(free, weapon = false) {
  const parts = [];
  for (let k = 3; k >= 1; k--) if (free?.[k]) parts.push(h("span", { class: "free" }, slotIcon(k, weapon), `×${free[k]}`));
  return parts.length ? h("span", { class: "frees" }, parts) : h("span", { class: "muted" }, "—");
}

function freeSlotsText(free) {
  const parts = [];
  for (let k = 3; k >= 1; k--) if (free?.[k]) parts.push(tr("{k}级×{n}", { k, n: free[k] }));
  return parts.join(" ") || tr("无");
}

function makeSortable(el, index, list, onDone) {
  el.draggable = true;
  el.addEventListener("dragstart", (e) => {
    e.dataTransfer.setData("text/plain", String(index));
    e.dataTransfer.effectAllowed = "move";
    el.classList.add("dragging");
  });
  el.addEventListener("dragend", () => el.classList.remove("dragging"));
  el.addEventListener("dragover", (e) => { e.preventDefault(); el.classList.add("drag-over"); });
  el.addEventListener("dragleave", () => el.classList.remove("drag-over"));
  el.addEventListener("drop", (e) => {
    e.preventDefault();
    el.classList.remove("drag-over");
    const from = Number(e.dataTransfer.getData("text/plain"));
    if (Number.isNaN(from) || from === index) return;
    const [item] = list.splice(from, 1);
    list.splice(index, 0, item);
    onDone();
  });
}

// ---------- modal & menu ----------

function openModal({ title, narrow, tools, body, foot, onClose }) {
  const root = document.getElementById("modalRoot");
  const close = () => {
    if (!back.isConnected) return;
    back.remove();
    document.removeEventListener("keydown", onKey);
    onClose?.();
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const bodyEl = h("div", { class: "modal-body" });
  const modal = h("div", { class: `modal${narrow ? " narrow" : ""}` },
    h("div", { class: "modal-head" }, title, h("button", { class: "icon-btn", onClick: close }, "✕")),
    tools ? h("div", { class: "modal-tools" }, tools) : null,
    bodyEl,
    foot ? h("div", { class: "modal-foot" }, foot(close)) : null);
  const back = h("div", { class: "modal-back", onMousedown: (e) => { if (e.target === back) close(); } }, modal);
  root.append(back);
  document.addEventListener("keydown", onKey);
  body(bodyEl, close);
  modal.querySelector("input[type=search], input[type=text]")?.focus();
  return close;
}

// askText asks for a line of text; onOK gets it trimmed, if not empty.
function askText(title, value, okLabel, onOK) {
  const input = h("input", { type: "text", value });
  const ok = (close) => { const v = input.value.trim(); if (v) { close(); onOK(v); } };
  openModal({
    title, narrow: true,
    body: (el, close) => {
      input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) ok(close); });
      el.append(h("div", { class: "ask" }, input));
      requestAnimationFrame(() => input.select());
    },
    foot: (close) => [
      h("button", { class: "btn", onClick: close }, tr("取消")),
      h("button", { class: "btn primary", onClick: () => ok(close) }, okLabel),
    ],
  });
}

// askConfirm asks before a destructive action.
function askConfirm(title, okLabel, onOK) {
  openModal({
    title, narrow: true, body: () => {},
    foot: (close) => [
      h("button", { class: "btn", onClick: close }, tr("取消")),
      h("button", { class: "btn primary danger", onClick: () => { close(); onOK(); } }, okLabel),
    ],
  });
}

// openMenu shows a small popover menu under anchor.
function openMenu(anchor, items) {
  document.querySelector(".menu")?.remove();
  const r = anchor.getBoundingClientRect();
  const menu = h("div", { class: "menu", style: { top: `${r.bottom + 4 + window.scrollY}px`, left: `${r.left + window.scrollX}px` } },
    items.map((it) => it ? h("div", { class: `menu-item${it.danger ? " danger" : ""}`, onClick: () => { menu.remove(); it.onClick(); } }, it.label, it.extra ?? null) : h("div", { class: "menu-sep" })));
  document.body.append(menu);
  setTimeout(() => document.addEventListener("mousedown", function off(e) {
    if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener("mousedown", off); }
  }));
}

// ---------- top-level rendering ----------

function render() {
  renderNav();
  const page = document.getElementById("page");
  if (R.page === "search") {
    if (!document.getElementById("q")) {
      page.replaceChildren(h("div", { class: "layout" },
        h("aside", { class: "panel query", id: "q" }),
        h("section", { class: "panel results", id: "r" }),
        h("section", { class: "panel detail", id: "d" })));
    }
    renderQuery();
    renderResults();
    renderDetail();
  } else if (R.page === "saved") {
    page.replaceChildren(renderSavedPage());
  } else {
    page.replaceChildren(renderInventory());
  }
}

function go(page) {
  R.page = page;
  render();
}

function renderNav() {
  const tab = (id, label, extra) => h("button", { class: `nav-tab${R.page === id ? " on" : ""}`, onClick: () => go(id) }, label, extra);
  document.getElementById("nav").replaceChildren(
    tab("search", tr("配装搜索")),
    tab("saved", tr("我的配装")),
    tab("inventory", tr("仓库与设置")));
}

// ---------- query panel ----------

function renderQuery() {
  const root = document.getElementById("q");
  const scroll = root.scrollTop;
  root.replaceChildren(...[weaponBlock(), skillsBlock(), pinsBlock(), inventorySummary()].filter(Boolean));
  root.scrollTop = scroll;
}

function block(title, action, ...content) {
  return h("div", { class: "block" },
    h("div", { class: "block-head" }, h("div", { class: "block-title" }, title), action ?? null),
    ...content);
}

function weaponRefInfo(ref) {
  if (ref.id) {
    const w = M.weapon.get(ref.id);
    if (!w) return null;
    const elem = w.element ? ` · ${ELEMENT_NAMES[w.element] ?? w.element}${w.elemDmg}` : "";
    return { name: w.name, rarity: w.rarity, slots: w.slots, meta: `${WEAPON_KINDS[w.kind] ?? w.kind} · ${tr("攻{n}", { n: w.attack })} · ${tr("会心{n}%", { n: w.affinity })}${elem}`, skills: skillsText(w.skills) };
  }
  const c = U.customWeapons.find((c) => c.key === ref.key);
  if (!c) return null;
  return { name: c.name || tr("自定义武器"), slots: c.slots.filter((s) => s > 0), meta: tr("自定义武器"), skills: allSkillsText(c) };
}

function weaponBlock() {
  const f = F();
  f.weapons = f.weapons.filter((r) => weaponRefInfo(r));
  const rows = f.weapons.map((ref, i) => {
    const w = weaponRefInfo(ref);
    return h("div", { class: "weapon-row" },
      h("div", { class: "grow" },
        h("div", { class: "row" }, h("span", { class: `name ${rarityClass(w.rarity)}` }, w.name), slotIcons(w.slots, true)),
        h("div", { class: "muted small" }, w.meta, w.skills ? ` · ${w.skills}` : "")),
      h("button", { class: "icon-btn", title: tr("移除"), onClick: () => { f.weapons.splice(i, 1); changed(); } }, "✕"));
  });
  return block(f.weapons.length > 1 ? tr("武器（{n} 把候选）", { n: f.weapons.length }) : tr("武器"),
    h("button", { class: "link", onClick: openWeaponPicker }, f.weapons.length ? tr("更改") : tr("选择")),
    rows.length ? rows : h("button", { class: "placeholder", onClick: openWeaponPicker }, tr("选择武器"), h("span", { class: "muted small" }, tr(" · 未选择时不计武器孔"))));
}

function skillsBlock() {
  const f = F();
  const rows = f.skills.map((t, i) => skillRow(t, i));
  return block(tr("技能"),
    h("div", { class: "row gap4" },
      h("button", { class: "link", onClick: (e) => presetMenu(e.currentTarget) }, tr("组合")),
      h("button", { class: "link", onClick: openSkillBrowser }, tr("浏览"))),
    skillAutocomplete(),
    h("div", { class: "skill-list" }, rows),
    f.skills.length
      ? h("div", { class: "legend" },
        h("span", null, h("i", { class: "sw req" }), tr("必须达到")),
        h("span", null, h("i", { class: "sw opt" }), tr("尽量提高")),
        h("span", { class: "muted" }, tr("点击方块切换，拖动排序")))
      : null);
}

// setLevels stores a required level r and target level tgt (r <= tgt) on a skill target.
function setLevels(t, r, tgt) {
  t.level = tgt;
  t.required = r > 0;
  if (r > 0 && r < tgt) t.min = r; else delete t.min;
}

// cycleLevel advances level box k through gray → gold (追加) → red (必须) → gray,
// keeping required levels a prefix of the targeted ones.
function cycleLevel(t, k) {
  const r = reqLevel(t), tgt = t.level;
  if (k > tgt) setLevels(t, r, k);
  else if (k > r) setLevels(t, k, tgt);
  else setLevels(t, Math.min(r, k - 1), k - 1);
}

function levelLabel(t) {
  const r = reqLevel(t), tgt = t.level;
  if (tgt <= 0) return tr("不启用");
  if (r === tgt) return tr("必须{r}", { r });
  if (r === 0) return tr("追加至{n}", { n: tgt });
  return `${tr("必须{r}", { r })} · ${tr("追加至{n}", { n: tgt })}`;
}

function skillRow(t, i) {
  const f = F();
  const sk = M.skill.get(t.skill);
  if (!sk) return null;
  const set = isSetSkill(sk);
  const r = reqLevel(t);
  const row = h("div", { class: `skill-row${t.level <= 0 ? " disabled" : ""}`, "data-skill": t.skill },
    h("span", { class: "handle", title: tr("拖动调整顺序") }, "⋮⋮"),
    h("span", { class: "skill-name", title: rankDesc(t.skill, t.level) }, h("span", { class: `kind-dot kind-${sk.kind}` }), sk.name),
    h("div", { class: "lvboxes" }, sk.ranks.map((rk) => {
      const state = rk.level <= r ? "req" : rk.level <= t.level ? "opt" : "off";
      const next = { off: tr("追加"), opt: tr("必须"), req: tr("不要") }[state];
      return h("button", {
        class: `lvbox ${state}`,
        title: `${set ? `Lv${rk.level}${tr("（{n}件）", { n: rk.pieces })}${rk.name ? " " + rk.name : ""}` : `Lv${rk.level}${tr("：")}${rk.desc}`}\n${tr("点击 → {next}", { next })}`,
        onClick: () => { cycleLevel(t, rk.level); changed(); },
      }, rk.level);
    })),
    h("button", { class: "icon-btn", title: tr("移除"), onClick: () => { f.skills.splice(i, 1); changed(); } }, "✕"),
    h("span", { class: `lv-label ${r ? "req" : "opt"}` }, levelLabel(t), set && t.level > 0 ? h("span", { class: "muted" }, ` · ${tr("{n}件", { n: piecesFor(sk, r || t.level) })}`) : null));
  makeSortable(row, i, f.skills, changed);
  return row;
}

function addSkill(id) {
  const sk = M.skill.get(id);
  if (!sk || F().skills.some((t) => t.skill === id)) return;
  F().skills.push({ skill: id, level: isSetSkill(sk) ? 1 : sk.maxLevel, required: true });
  changed();
}

function skillAutocomplete() {
  let sel = 0, items = [];
  const list = h("div", { class: "ac-list" });
  const input = h("input", { type: "text", class: "ac-input", placeholder: tr("添加技能（中文 / English）") });
  const draw = () => {
    const q = input.value.trim();
    const chosen = new Set(F().skills.map((t) => t.skill));
    items = q ? D.skills.filter((s) => !chosen.has(s.id) && matches(q, s.name, s.nameEn))
      .sort((a, b) => (a.name.startsWith(q) ? 0 : 1) - (b.name.startsWith(q) ? 0 : 1) || a.name.length - b.name.length).slice(0, 10) : [];
    sel = Math.min(sel, Math.max(0, items.length - 1));
    list.replaceChildren(...items.map((s, i) => h("div", {
      class: `ac-item${i === sel ? " on" : ""}`,
      onMousedown: (e) => { e.preventDefault(); pick(s); },
    }, h("span", { class: `kind-dot kind-${s.kind}` }), s.name, h("span", { class: "muted small" }, `  ${KIND_NAMES[s.kind]} · Lv${s.maxLevel}`))));
    list.style.display = items.length ? "block" : "none";
  };
  const pick = (s) => {
    input.value = "";
    addSkill(s.id);
    requestAnimationFrame(() => document.querySelector("#q .ac-input")?.focus());
  };
  input.addEventListener("input", () => { sel = 0; draw(); });
  input.addEventListener("blur", () => { list.style.display = "none"; });
  input.addEventListener("focus", draw);
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown") { sel = Math.min(sel + 1, items.length - 1); draw(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
    else if (e.key === "Enter" && items[sel]) { pick(items[sel]); e.preventDefault(); }
    else if (e.key === "Escape") { input.value = ""; draw(); }
  });
  return h("div", { class: "ac" }, input, list);
}

function presetMenu(anchor) {
  const f = F();
  const items = U.presets.map((p, i) => ({
    label: p.name,
    extra: h("span", { class: "menu-x", title: tr("删除"), onMousedown: (e) => {
      e.stopPropagation();
      U.presets.splice(i, 1);
      persist();
      document.querySelector(".menu")?.remove();
      toast(tr("已删除「{name}」", { name: p.name }));
    } }, "✕"),
    onClick: () => { f.skills = structuredClone(p.skills); changed(); toast(tr("已载入「{name}」", { name: p.name })); },
  }));
  if (!items.length) items.push({ label: h("span", { class: "muted" }, tr("还没有保存的组合")), onClick: () => {} });
  items.push(null, { label: tr("保存当前技能为组合…"), onClick: () => {
    if (!f.skills.length) return toast(tr("请先添加技能"));
    askText(tr("组合名称"), tr("组合 {n}", { n: U.presets.length + 1 }), tr("保存"), (name) => {
      const i = U.presets.findIndex((p) => p.name === name);
      const p = { name, skills: structuredClone(f.skills) };
      if (i >= 0) U.presets[i] = p; else U.presets.push(p);
      persist();
      toast(tr("已保存组合"));
    });
  } });
  if (f.skills.length) items.push({ label: tr("清空技能"), danger: true, onClick: () => { f.skills = []; changed(); } });
  openMenu(anchor, items);
}

function openSkillBrowser() {
  let q = "", kind = "all", bodyEl;
  const f = F();
  const search = h("input", { type: "search", placeholder: tr("搜索技能"), class: "grow", onInput: (e) => { q = e.target.value; draw(); } });
  const tabs = h("div", { class: "tabs" });
  const drawTabs = () => tabs.replaceChildren(...[["all", tr("全部")], ["armor", tr("防具")], ["weapon", tr("武器")], ["set", tr("系列")], ["group", tr("组合")]].map(([k, n]) =>
    h("button", { class: `tab${kind === k ? " on" : ""}`, onClick: () => { kind = k; drawTabs(); draw(); } }, n)));
  const draw = () => {
    const chosen = new Set(f.skills.map((s) => s.skill));
    const list = D.skills.filter((s) => (kind === "all" || s.kind === kind) && matches(q, s.name, s.nameEn))
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, LANG));
    bodyEl.replaceChildren(h("div", { class: "checklist" }, list.map((s) => h("label", { class: "check-item on", title: s.desc || "" },
      h("input", { type: "checkbox", checked: chosen.has(s.id), onChange: () => {
        const i = f.skills.findIndex((t) => t.skill === s.id);
        if (i >= 0) { f.skills.splice(i, 1); changed(); } else addSkill(s.id);
        draw();
      } }),
      h("span", { class: `kind-dot kind-${s.kind}` }), s.name, h("span", { class: "muted small" }, ` Lv${s.maxLevel}`)))));
  };
  drawTabs();
  openModal({ title: tr("浏览技能"), tools: [search, tabs], body: (el) => { bodyEl = el; draw(); },
    foot: (close) => [h("button", { class: "btn primary", onClick: close }, tr("完成"))] });
}

function pinsBlock() {
  const f = F();
  const chips = [];
  for (const p of ARMOR_PARTS) {
    const a = f.pinned[p] && M.armor.get(f.pinned[p]);
    if (a) chips.push(h("span", { class: "chip pin", title: tr("固定：搜索只使用此装备") }, `${PART_NAMES[p]} · ${a.name}`,
      h("button", { class: "chip-x", onClick: () => { delete f.pinned[p]; changed(); } }, "✕")));
  }
  for (const id of f.excludeArmor) {
    const a = M.armor.get(id);
    if (a) chips.push(h("span", { class: "chip excl", title: tr("排除：搜索不会使用此装备") }, a.name,
      h("button", { class: "chip-x", onClick: () => { f.excludeArmor = f.excludeArmor.filter((x) => x !== id); changed(); } }, "✕")));
  }
  return block(tr("固定 / 排除装备"), h("button", { class: "link", onClick: (e) => openMenu(e.currentTarget, ARMOR_PARTS.map((p) => ({ label: tr("{part}防具…", { part: PART_NAMES[p] }), onClick: () => openArmorPicker(p) }))) }, tr("按部位选择")),
    chips.length ? h("div", { class: "chips" }, chips) : null);
}

// inventorySummary lists inventory settings that differ from the defaults.
function inventorySummary() {
  const f = F();
  const customs = U.customCharms.filter((c) => c.enabled !== false).length;
  const parts = [
    f.useCharms ? null : tr("不用可制作护石"),
    f.excludeCharms.length && f.useCharms ? tr("缺 {n} 种护石", { n: f.excludeCharms.length }) : null,
    customs ? tr("自定义护石 ×{n}", { n: customs }) : null,
    f.excludeDecos.length ? tr("缺 {n} 种珠子", { n: f.excludeDecos.length }) : null,
    Object.keys(f.decoCounts).length ? tr("{n} 种珠子数量有限", { n: Object.keys(f.decoCounts).length }) : null,
    f.transcend ? null : tr("不用极限强化"),
    f.minRarity ? tr("稀有度 ≥{n}", { n: f.minRarity }) : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return h("div", { class: "inv-summary" }, parts.join(" · "), " ",
    h("button", { class: "link", onClick: () => go("inventory") }, tr("仓库设置")));
}

// ----- weapon picker -----

function openWeaponPicker() {
  const f = F();
  let q = "", kind = U.lastWeaponKind || "long-sword", minR = 8, bodyEl;
  const search = h("input", { type: "search", placeholder: tr("搜索武器"), class: "grow", onInput: (e) => { q = e.target.value; draw(); } });
  const tabs = h("div", { class: "tabs" });
  const rsel = h("select", { onChange: (e) => { minR = Number(e.target.value); draw(); } },
    [[8, tr("稀有度8")], [7, tr("稀有度7+")], [5, tr("稀有度5+")], [0, tr("全部")]].map(([v, n]) => h("option", { value: v, selected: v === minR }, n)));
  const drawTabs = () => tabs.replaceChildren(...[...Object.entries(WEAPON_KINDS), ["custom", tr("自定义")]].map(([k, n]) =>
    h("button", { class: `tab${kind === k ? " on" : ""}`, onClick: () => { kind = k; U.lastWeaponKind = k; drawTabs(); draw(); } }, n)));
  const same = (a, b) => (a.id && a.id === b.id) || (a.key && a.key === b.key);
  const toggle = (ref) => {
    const i = f.weapons.findIndex((r) => same(r, ref));
    if (i >= 0) f.weapons.splice(i, 1); else f.weapons.push(ref);
    changed(); draw();
  };
  const row = (ref, info, extra) => h("div", { class: `list-row${f.weapons.some((r) => same(r, ref)) ? " selected" : ""}`, onClick: () => toggle(ref) },
    h("div", { class: "grow" },
      h("div", { class: "row" }, h("span", { class: rarityClass(info.rarity) }, info.name), slotIcons(info.slots, true)),
      h("div", { class: "meta" }, info.meta, info.skills ? ` · ${info.skills}` : "")), extra);
  const draw = () => {
    if (kind === "custom") {
      bodyEl.replaceChildren(...U.customWeapons.map((c) => row({ key: c.key }, weaponRefInfo({ key: c.key }))),
        h("button", { class: "btn", style: { marginTop: "8px" }, onClick: () => editCustomWeapon(null, draw) }, tr("新建自定义武器")));
      return;
    }
    const list = D.weapons.filter((w) => w.kind === kind && w.rarity >= minR && matches(q, w.name, w.nameEn))
      .sort((a, b) => b.rarity - a.rarity || b.attack - a.attack);
    bodyEl.replaceChildren(...list.map((w) => row({ id: w.id }, weaponRefInfo({ id: w.id }), h("span", { class: "muted small" }, tr("稀有度{n}", { n: w.rarity })))));
    if (!list.length) bodyEl.append(h("div", { class: "empty" }, tr("没有符合条件的武器")));
  };
  drawTabs();
  openModal({ title: tr("选择武器（可多选作为候选）"), tools: [search, rsel, tabs], body: (el) => { bodyEl = el; draw(); },
    foot: (close) => [h("button", { class: "btn primary", onClick: close }, tr("完成"))] });
}

// ----- armor picker -----

function openArmorPicker(part) {
  const f = F();
  let q = "", minR = 5, onlyRel = false, bodyEl;
  const search = h("input", { type: "search", placeholder: tr("搜索防具 / 技能"), class: "grow", onInput: (e) => { q = e.target.value; draw(); } });
  const rsel = h("select", { onChange: (e) => { minR = Number(e.target.value); draw(); } },
    [[0, tr("全部稀有度")], [5, tr("稀有度5+")], [7, tr("稀有度7+")], [8, tr("稀有度8")]].map(([v, n]) => h("option", { value: v, selected: v === minR }, n)));
  const rel = h("label", { class: "row small" }, h("input", { type: "checkbox", onChange: (e) => { onlyRel = e.target.checked; draw(); } }), tr("仅含目标技能"));
  const draw = () => {
    const targets = new Set(f.skills.map((s) => s.skill));
    const excl = new Set(f.excludeArmor);
    const list = D.armor.filter((a) => a.part === part && a.rarity >= minR
      && (!onlyRel || a.skills.some((s) => targets.has(s.skill)) || a.setSkills.some((s) => targets.has(s)))
      && matches(q, a.name, a.nameEn, a.setName, ...a.skills.map((s) => skillName(s.skill)), ...a.setSkills.map(skillName)))
      .sort((a, b) => b.rarity - a.rarity || b.defense - a.defense);
    bodyEl.replaceChildren(...list.map((a) => {
      const pinned = f.pinned[part] === a.id, isEx = excl.has(a.id);
      return h("div", { class: `list-row${pinned ? " selected" : ""}${isEx ? " excluded" : ""}` },
        h("div", { class: "grow" },
          h("div", { class: "row" }, h("span", { class: rarityClass(a.rarity) }, a.name), slotIcons(a.slots), h("span", { class: "muted small" }, tr("防御 {n}", { n: a.defense }))),
          h("div", { class: "meta" }, skillsText(a.skills), a.setSkills.length ? h("span", { class: "set-text" }, "  " + setSkillsText(a.setSkills)) : null)),
        h("button", { class: `btn tiny${pinned ? " on" : ""}`, onClick: () => {
          if (pinned) delete f.pinned[part]; else { f.pinned[part] = a.id; f.excludeArmor = f.excludeArmor.filter((x) => x !== a.id); }
          changed(); draw();
        } }, pinned ? tr("已固定") : tr("固定")),
        h("button", { class: `btn tiny${isEx ? " on" : ""}`, onClick: () => {
          if (isEx) f.excludeArmor = f.excludeArmor.filter((x) => x !== a.id);
          else { f.excludeArmor.push(a.id); if (pinned) delete f.pinned[part]; }
          changed(); draw();
        } }, isEx ? tr("已排除") : tr("排除")));
    }));
  };
  openModal({ title: tr("{part}防具", { part: PART_NAMES[part] }), tools: [search, rsel, rel], body: (el) => { bodyEl = el; draw(); },
    foot: (close) => [h("button", { class: "btn primary", onClick: close }, tr("完成"))] });
}

// ---------- search ----------

function buildRequest() {
  const f = F();
  return {
    skills: f.skills,
    criteria: f.criteria,
    weapons: f.weapons.flatMap((r) => {
      if (r.id) return [{ id: r.id }];
      const c = U.customWeapons.find((c) => c.key === r.key);
      return c ? [{ key: c.key, name: c.name, slots: c.slots, skills: c.skills, setSkills: c.setSkills }] : [];
    }),
    useCharms: f.useCharms,
    customCharms: U.customCharms.filter((c) => c.enabled !== false),
    pinned: f.pinned,
    excludeArmor: f.excludeArmor,
    excludeDecos: f.excludeDecos,
    decoCounts: f.decoCounts,
    excludeCharms: f.excludeCharms,
    transcend: f.transcend,
    minRarity: f.minRarity,
    maxResults: f.maxResults,
  };
}

// serverEngine searches on the local Go server.
const serverEngine = {
  ready: true,
  ctrl: null,
  async solve(req, onProgress) {
    this.ctrl = new AbortController();
    const res = await fetch("api/search", { method: "POST", body: JSON.stringify(req), signal: this.ctrl.signal });
    if (!res.ok) throw new Error(await res.text());
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "", result = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.type === "progress") onProgress(msg.done, msg.total);
        else if (msg.type === "result") result = msg.result;
      }
    }
    return result;
  },
  cancel() { this.ctrl?.abort(); },
};

// wasmEngine runs the WebAssembly solver in a worker. Cancelling replaces the
// worker, since a running WebAssembly call cannot be interrupted.
const wasmEngine = {
  ready: false,
  error: "",
  worker: null,
  booted: null,
  pending: null,
  nextId: 0,
  // start takes a promise of the game data, so compiling overlaps its download.
  start(data) {
    this.data = data;
    this.module = (async () => {
      const r = await fetch(`solver.wasm.gz?v=${BUILD}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      // A host may already have decoded the gzip via Content-Encoding.
      const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
      return WebAssembly.compile(gzip ? await streamBytes(bytes, new DecompressionStream("gzip")) : bytes);
    })();
    this.spawn();
  },
  spawn() {
    const w = new Worker(`worker.js?v=${BUILD}`);
    this.worker = w;
    this.booted = Promise.all([this.module, this.data]).then(([module, data]) => new Promise((resolve, reject) => {
      w.onmessage = (e) => (e.data.type === "ready" ? resolve() : reject(new Error(e.data.error)));
      w.onerror = (e) => reject(new Error(e.message || "worker error"));
      w.postMessage({ type: "init", module, data });
    }));
    this.booted.then(() => { this.ready = true; }, (e) => { this.error = String(e.message || e); });
  },
  solve(req, onProgress) {
    const p = { id: ++this.nextId, sent: false };
    return new Promise((resolve, reject) => {
      p.reject = reject;
      this.pending = p;
      this.booted.then(() => {
        if (this.pending !== p) return; // cancelled while the worker was starting
        const w = this.worker;
        w.onmessage = (e) => {
          const m = e.data;
          if (m.id !== p.id) return;
          if (m.type === "progress") onProgress(m.done, m.total);
          else if (m.type === "result") { this.pending = null; resolve(m.result); }
        };
        w.onerror = (e) => {
          this.pending = null;
          reject(new Error(e.message || tr("搜索出错")));
          w.terminate();
          this.spawn();
        };
        w.postMessage({ type: "solve", id: p.id, req });
        p.sent = true;
      }, reject);
    });
  },
  cancel() {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    p.reject(new DOMException("cancelled", "AbortError"));
    if (p.sent) {
      this.worker.terminate();
      this.spawn();
    }
  },
};

let engine = serverEngine;

const hasActiveSkills = () => F().skills.some((t) => t.level > 0);

let searchTimer;
function scheduleSearch(delay = 250) {
  clearTimeout(searchTimer);
  if (!hasActiveSkills()) {
    engine.cancel();
    R.seq++;
    R.result = null; R.running = false;
    if (R.page === "search") { renderResults(); renderDetail(); }
    return;
  }
  searchTimer = setTimeout(runSearch, delay);
}

// buildKey identifies a build by its pieces and decorations.
function buildKey(b) {
  return JSON.stringify(b.pieces.map((p) => [p.source, p.id, p.key, p.decos, p.weaponDecos]));
}

async function runSearch() {
  engine.cancel();
  const seq = ++R.seq;
  const prevKey = R.result?.builds?.[R.active] ? buildKey(R.result.builds[R.active]) : null;
  const targets = structuredClone(F().skills);
  Object.assign(R, { running: true, slow: false, done: 0, total: 0, error: "" });
  const slowTimer = setTimeout(() => { if (seq === R.seq) { R.slow = true; renderResults(); } }, 700);
  if (R.page === "search") renderResults();
  let result = null;
  try {
    result = await engine.solve(buildRequest(), (done, total) => {
      if (seq === R.seq) { R.done = done; R.total = total; renderProgress(); }
    });
  } catch (e) {
    if (e.name === "AbortError") { clearTimeout(slowTimer); return; }
    if (seq === R.seq) R.error = engine.error ? tr("搜索引擎加载失败（{err}）。请使用最新版的 Chrome、Edge、Firefox 或 Safari。", { err: engine.error }) : String(e.message || e);
  }
  clearTimeout(slowTimer);
  if (seq !== R.seq) return;
  R.running = false;
  if (result) {
    R.result = result;
    R.targets = targets;
    const keep = prevKey ? result.builds?.findIndex((b) => buildKey(b) === prevKey) : -1;
    R.active = keep >= 0 ? keep : 0;
  }
  if (R.page === "search") { renderResults(); renderDetail(); }
}

function stopSearch() {
  engine.cancel();
  R.seq++;
  R.running = false;
  renderResults();
}

// ---------- results ----------

function renderProgress() {
  const bar = document.querySelector("#r .progress > div");
  if (bar) bar.style.width = `${R.total ? (100 * R.done) / R.total : 3}%`;
}

function sortBar() {
  const f = F();
  if (!f.criteria.includes("skills")) f.criteria.unshift("skills");
  return h("div", { class: "sort-bar" },
    h("span", { class: "muted" }, tr("排序")),
    f.criteria.filter((c) => CRITERIA[c]).map((c, i) => [i ? h("span", { class: "sep" }, "›") : null, h("span", { title: CRITERIA[c].sub }, CRITERIA[c].title)]),
    h("button", { class: "link", onClick: openCriteriaEditor }, tr("调整")));
}

function openCriteriaEditor() {
  const f = F();
  openModal({
    title: tr("排序依据"), narrow: true,
    body: (el) => {
      const draw = () => {
        const remaining = Object.keys(CRITERIA).filter((k) => !f.criteria.includes(k));
        el.replaceChildren(
          h("div", { class: "hint", style: { marginBottom: "10px" } }, tr("先比第 1 条，相同再比下一条。拖动调整顺序。")),
          ...f.criteria.map((id, i) => {
            const c = CRITERIA[id];
            const item = h("div", { class: "crit-item" },
              h("span", { class: "handle" }, "⋮⋮"), h("span", { class: "crit-num" }, i + 1),
              h("div", { class: "grow" }, h("div", null, c.title), h("div", { class: "muted small" }, c.sub)),
              c.fixed ? null : h("button", { class: "icon-btn", onClick: () => { f.criteria.splice(i, 1); changed(); draw(); } }, "✕"));
            makeSortable(item, i, f.criteria, () => { changed(); draw(); });
            return item;
          }),
          remaining.length ? h("div", { class: "block-title", style: { margin: "14px 0 6px" } }, tr("可添加")) : null,
          h("div", { class: "chips" }, remaining.map((k) => h("button", { class: "chip add", title: CRITERIA[k].sub, onClick: () => { f.criteria.push(k); changed(); draw(); } }, CRITERIA[k].title))));
      };
      draw();
    },
    foot: (close) => [h("button", { class: "btn primary", onClick: close }, tr("完成"))],
  });
}

function renderResults() {
  const root = document.getElementById("r");
  if (!root) return;
  const res = R.result;
  const status = !(R.running && R.slow) ? null
    : engine.ready ? h("span", { class: "status" }, h("span", { class: "spinner" }), tr("搜索中"), h("button", { class: "link", onClick: stopSearch }, tr("停止")))
    : h("span", { class: "status" }, h("span", { class: "spinner" }), tr("正在加载"));
  const count = res?.builds && hasActiveSkills() ? tr("{n} 套配装", { n: res.builds.length }) : tr("配装");
  const kids = [
    h("div", { class: "results-head" },
      h("div", { class: "row" }, h("h2", { class: "grow" }, count), status),
      sortBar(),
      R.running && R.slow ? h("div", { class: "progress" }, h("div", { style: { width: "3%" } })) : null),
  ];
  if (R.error) kids.push(h("div", { class: "banner error" }, R.error));
  if (res?.error) kids.push(h("div", { class: "banner error" }, errorText(res.error)));
  if (res?.cancelled) kids.push(h("div", { class: "banner" }, tr("搜索已停止，以下为停止前找到的结果（不保证最优）。")));
  if (res?.relaxed) kids.push(relaxedBanner(res));
  if (!hasActiveSkills()) {
    kids.push(h("div", { class: "empty" }, h("img", { class: "empty-cat cat-art", src: "cat.png", alt: "" }), h("div", null, tr("选择武器并添加技能。"))));
  } else if (res?.builds?.length) {
    kids.push(resultsTable(res));
  } else if (res && !res.error && !R.running) {
    kids.push(h("div", { class: "empty" }, tr("没有配装。检查固定或排除的装备。")));
  }
  root.replaceChildren(...kids);
  root.classList.toggle("stale", R.running);
  renderProgress();
}

// relaxedBanner explains why no build meets every required skill.
function relaxedBanner(res) {
  const req = R.targets.filter((t) => t.required);
  const sets = req.map((t) => ({ t, sk: M.skill.get(t.skill) })).filter(({ sk }) => sk && isSetSkill(sk));
  const pieces = sets.reduce((n, { t, sk }) => n + piecesFor(sk, reqLevel(t)), 0);
  const lines = [h("b", null, tr("没有配装能满足全部「必须」技能。")), tr("以下结果按技能顺序尽量接近。")];
  if (sets.length > 1 && pieces > 5) {
    lines.push(tr("系列/组合技能共需 {n} 件防具（{list}），超过 5 件。", {
      n: pieces,
      list: sets.map(({ t, sk }) => tr("{name} Lv{lv} 需{n}件", { name: sk.name, lv: reqLevel(t), n: piecesFor(sk, reqLevel(t)) })).join(tr("，")),
    }));
  }
  const best = res.builds?.[0];
  if (best) {
    const lv = new Map(best.skills.map((s) => [s.skill, s.level]));
    const miss = req.filter((t) => (lv.get(t.skill) ?? 0) < reqLevel(t));
    if (miss.length) lines.push(h("span", null, tr("最接近的配装仍缺少："), miss.map((t, i) => [i ? tr("，") : "",
      tr("{name} Lv{lv}（当前 Lv{cur}）", { name: skillName(t.skill), lv: reqLevel(t), cur: lv.get(t.skill) ?? 0 }),
      h("button", { class: "link", onClick: () => openShortfall(t.skill, best) }, tr("为什么？"))])));
  }
  return h("div", { class: "banner" }, lines.map((l) => h("div", null, l)));
}

function cellClass(have, t) {
  return have >= t.level ? "ok" : have > 0 && have >= reqLevel(t) ? "part" : "miss";
}

// resultsTable shows only what differs between builds: skills every build
// already maxes are summarized above the table.
function resultsTable(res) {
  const builds = res.builds;
  const lvs = builds.map((b) => new Map(b.skills.map((s) => [s.skill, s.level])));
  const allMet = [], cols = [];
  for (const t of R.targets) {
    if (!M.skill.get(t.skill)) continue;
    if (lvs.every((m) => (m.get(t.skill) ?? 0) >= t.level)) allMet.push(t); else cols.push(t);
  }
  const weaponVaries = new Set(builds.map((b) => pieceName(b.pieces[0]))).size > 1;
  const anyWeaponSlots = builds.some((b) => b.pieces.some((p) => p.weaponSlots.length));
  const head = h("tr", null,
    h("th", null, "#"),
    cols.map((t) => h("th", { title: tr("{name}（{req} / 目标{n}）", { name: skillName(t.skill), req: reqLabel(t), n: t.level }) }, skillName(t.skill))),
    h("th", null, tr("防具空孔")),
    anyWeaponSlots ? h("th", null, tr("武器空孔")) : null,
    h("th", { class: "num" }, tr("防御")));
  const rows = builds.map((b, i) => {
    const pieces = b.pieces.filter((p) => p.source !== "none" && (p.part !== "weapon" || weaponVaries));
    return h("tbody", { class: `build-row${R.active === i ? " active" : ""}`, onClick: () => { R.active = i; renderResults(); renderDetail(); } },
      h("tr", null,
        h("td", { class: "rank" }, i + 1),
        cols.map((t) => {
          const v = lvs[i].get(t.skill) ?? 0;
          return h("td", { class: `lv ${cellClass(v, t)}` }, v, h("span", { class: "of" }, `/${t.level}`));
        }),
        h("td", null, freeSlotsCell(b.freeArmor)),
        anyWeaponSlots ? h("td", null, freeSlotsCell(b.freeWeapon, true)) : null,
        h("td", { class: "num" }, b.defense)),
      h("tr", { class: "pieces-line" }, h("td"), h("td", { colspan: cols.length + 3 }, pieces.map(pieceName).join(" · "))));
  });
  return h("div", { class: "results-body" },
    allMet.length ? h("div", { class: "all-met" }, h("span", { class: "muted" }, tr("均已满足：")), allMet.map((t) => nameLv(skillName(t.skill), t.level)).join(" · ")) : null,
    h("table", { class: "rtable" }, h("thead", null, head), rows));
}

// ---------- shortfall analysis ----------

// analyzeSkill finds how high a skill can go under the current search and what
// holds it back, by re-running small searches that each maximize only that skill.
async function analyzeSkill(id, isCancelled) {
  const f = F();
  const sk = M.skill.get(id);
  const probe = { skill: id, level: sk.maxLevel, required: false };
  const others = f.skills.filter((t) => t.skill !== id && t.level > 0 && reqLevel(t) > 0)
    .map((t) => ({ skill: t.skill, level: reqLevel(t), required: true }));
  const base = { ...buildRequest(), criteria: ["skills"], maxResults: 1 };
  const max = async (over) => {
    if (isCancelled()) throw new DOMException("cancelled", "AbortError");
    const res = await engine.solve({ ...base, ...over }, () => {});
    if (!res || res.error) throw new Error(errorText(res?.error) || tr("搜索失败"));
    if (res.relaxed || !res.builds?.length) return null;
    return res.builds[0].skills.find((s) => s.skill === id)?.level ?? 0;
  };
  const full = await max({ skills: [probe], pinned: {}, excludeArmor: [], excludeDecos: [], decoCounts: {}, excludeCharms: [], useCharms: true, minRarity: 0 });
  const alone = await max({ skills: [probe] });
  const withReq = others.length ? await max({ skills: [...others, probe] }) : alone;
  const blockers = [];
  if (withReq != null && alone != null && withReq < alone && others.length > 1) {
    for (const r of others) {
      const lv = await max({ skills: [...others.filter((x) => x !== r), probe] });
      if (lv != null && lv > withReq) blockers.push({ skill: r.skill, level: r.level, lifted: lv });
    }
  } else if (withReq != null && alone != null && withReq < alone) {
    blockers.push({ skill: others[0].skill, level: others[0].level, lifted: alone });
  }
  return { full, alone, withReq, blockers };
}

// openShortfall explains why skill id is below its target in build b.
function openShortfall(id, b) {
  if (R.running) return toast(tr("请等搜索完成后再试"));
  const sk = M.skill.get(id);
  const t = F().skills.find((x) => x.skill === id);
  const have = b.skills.find((s) => s.skill === id)?.level ?? 0;
  const want = !t ? sk.maxLevel : have < reqLevel(t) ? reqLevel(t) : t.level;
  let cancelled = false, finished = false;
  openModal({
    title: tr("{name}：为什么没到 Lv{n}", { name: sk.name, n: want }), narrow: true,
    onClose: () => {
      cancelled = true;
      if (!finished) engine.cancel();
    },
    body: (el) => {
      el.append(h("div", { class: "status" }, h("span", { class: "spinner" }), tr("分析中…")));
      analyzeSkill(id, () => cancelled).then((a) => {
        finished = true;
        if (!cancelled) el.replaceChildren(shortfallText(sk, want, have, a));
      }, (e) => {
        finished = true;
        if (e.name !== "AbortError") el.replaceChildren(h("div", { class: "banner error" }, String(e.message || e)));
      });
    },
  });
}

function shortfallText(sk, want, have, a) {
  const lines = [];
  const p = (...kids) => lines.push(h("p", null, ...kids));
  if (a.withReq == null) {
    p(tr("其他「必须」技能之间已经无法同时满足。先放宽它们，再看这个技能。"));
  } else {
    p(h("b", null, tr("在当前条件下，{name} 最高 Lv{n}。", { name: sk.name, n: a.withReq })));
    if (a.full != null && a.full < want) {
      p(tr("即使不考虑其他技能、使用全部装备和珠子，最多也只能凑到 Lv{n}。这是游戏数据本身的上限。", { n: a.full }));
    } else if (a.alone != null && a.full != null && a.alone < a.full) {
      p(tr("固定或排除的装备、未拥有的珠子把上限压到了 Lv{n}（全部可用时可到 Lv{full}）。", { n: a.alone, full: a.full }));
    }
    if (a.alone != null && a.withReq < a.alone) {
      if (a.blockers.length) {
        p(tr("和「必须」技能冲突：单独时可到 Lv{alone}，同时满足以下技能时只能到 Lv{n}。", { alone: a.alone, n: a.withReq }));
        lines.push(h("ul", null, a.blockers.map((x) => h("li", null, `${skillName(x.skill)} ${tr("必须{r}", { r: x.level })}`, h("span", { class: "muted" }, ` · ${tr("放宽它可到 Lv{n}", { n: x.lifted })}`)))));
      } else {
        p(tr("和多个「必须」技能共同冲突：单独时可到 Lv{n}，但只放宽其中任何一个都不够。", { n: a.alone }));
      }
    }
    if (have < a.withReq) {
      p(tr("这套配装能到 Lv{n}，但会降低列表中排在前面的技能或排序依据。想优先提高它，就把它拖到更靠前的位置。", { n: a.withReq }));
    }
  }
  return h("div", { class: "about" }, lines);
}

// ---------- build detail (shared by search and saved pages) ----------

function renderDetail() {
  const root = document.getElementById("d");
  if (!root) return;
  const b = R.result?.builds?.[R.active];
  if (!b) {
    root.replaceChildren();
    return;
  }
  const saved = U.savedBuilds.find((e) => buildKey(e.build) === buildKey(b));
  root.replaceChildren(buildDetail(b, {
    mode: "search", targets: R.targets,
    title: tr("配装 #{n}", { n: R.active + 1 }),
    share: () => saved ?? snapshotEntry(b, defaultBuildName(b, R.targets)),
    actions: [
      saved
        ? h("button", { class: "btn", onClick: () => { R.savedActive = saved.id; go("saved"); } }, tr("已保存 · 查看"))
        : h("button", { class: "btn primary", onClick: () => saveBuild(b) }, tr("保存配装")),
    ],
  }));
}

function buildDetail(b, ctx) {
  const tabs = h("div", { class: "seg" },
    [["equip", tr("装备")], ["craft", tr("制作清单")]].map(([k, n]) => h("button", { class: R.detailTab === k ? "on" : "", onClick: () => { R.detailTab = k; rerenderDetail(); } }, n)));
  const tm = new Map(ctx.targets.map((t) => [t.skill, t]));
  const body = R.detailTab === "craft" ? craftList(b) : [
    h("div", { class: "dsec" }, b.pieces.map((p) => pieceRow(p, ctx))),
    h("div", { class: "dsec" }, h("h4", null, tr("技能")), [
      ...b.skills.filter((s) => s.level > 0),
      ...ctx.targets.filter((t) => t.level > 0 && !b.skills.some((s) => s.skill === t.skill && s.level > 0)).map((t) => ({ skill: t.skill, level: 0, pieces: 0 })),
    ].map((s) => skillTotalRow(s, tm, ctx.mode === "search" ? b : null))),
    h("div", { class: "dsec" },
      h("div", { class: "stat-grid" },
        stat(tr("防御力"), b.defense), stat(tr("防具空孔"), freeSlotsText(b.freeArmor)), stat(tr("武器空孔"), freeSlotsText(b.freeWeapon))),
      h("div", { class: "res-row" }, b.res.map((v, i) => h("span", { class: v < 0 ? "neg" : "" }, `${RES_NAMES[i]} ${v}`)))),
  ];
  return h("div", { class: "detail-inner" },
    h("div", { class: "detail-head" },
      typeof ctx.title === "string" ? h("h3", { class: "grow" }, ctx.title) : h("div", { class: "grow" }, ctx.title),
      ctx.share ? h("button", { class: "btn", onClick: (ev) => shareMenu(ev.currentTarget, ctx.share()) }, tr("分享")) : null,
      ctx.actions),
    ctx.extra ?? null,
    tabs, body);
}

function rerenderDetail() {
  if (R.page === "search") renderDetail(); else render();
}

function stat(k, v) {
  return h("div", { class: "stat" }, h("div", { class: "k" }, k), h("div", { class: "v" }, v));
}

function pieceSkills(p) {
  if (p.skills || p.setSkills) return allSkillsText(p);
  if (p.source === "armor") { const a = M.armor.get(p.id); return a ? allSkillsText(a) : ""; }
  if (p.source === "charm") return skillsText(M.charm.get(p.id)?.skills);
  if (p.source === "weapon") return skillsText(M.weapon.get(p.id)?.skills);
  if (p.source === "customCharm") return skillsText(U.customCharms.find((c) => c.key === p.key)?.skills);
  if (p.source === "customWeapon") { const c = U.customWeapons.find((c) => c.key === p.key); return c ? allSkillsText(c) : ""; }
  return "";
}

// pieceActions offers refine-and-research actions for a piece in a search result.
function pieceActions(p) {
  const f = F();
  if (p.source === "armor") {
    const pinned = f.pinned[p.part] === p.id;
    return [
      h("button", { class: `act${pinned ? " on" : ""}`, title: pinned ? tr("取消固定") : tr("固定此装备后重新搜索"), onClick: () => {
        if (pinned) delete f.pinned[p.part]; else f.pinned[p.part] = p.id;
        changed();
      } }, pinned ? tr("已固定") : tr("固定")),
      h("button", { class: "act", title: tr("排除此装备后重新搜索"), onClick: () => {
        f.excludeArmor.push(p.id);
        if (pinned) delete f.pinned[p.part];
        changed();
        toast(tr("已排除 {name}", { name: pieceName(p) }));
      } }, tr("排除")),
    ];
  }
  if (p.source === "charm") {
    return [h("button", { class: "act", title: tr("标记为未拥有后重新搜索"), onClick: () => { f.excludeCharms.push(p.id); changed(); toast(tr("已排除 {name}", { name: pieceName(p) })); } }, tr("排除"))];
  }
  if (p.source === "customCharm") {
    return [h("button", { class: "act", title: tr("停用此自定义护石后重新搜索"), onClick: () => {
      const c = U.customCharms.find((c) => c.key === p.key);
      if (c) { c.enabled = false; changed(); toast(tr("已停用 {name}", { name: pieceName(p) })); }
    } }, tr("停用"))];
  }
  return [];
}

function pieceRow(p, ctx) {
  const decoItems = [
    ...p.slots.map((s, i) => [s, p.decos[i], false]),
    ...p.weaponSlots.map((s, i) => [s, p.weaponDecos[i], true]),
  ].map(([size, id, w]) => {
    const d = id ? M.deco.get(id) : null;
    return h("span", { class: `deco${d ? "" : " empty-slot"}`, title: d ? skillsText(d.skills) : tr("空孔") }, slotIcon(size, w, !!d), d ? d.name : tr("空"));
  });
  const skills = pieceSkills(p);
  return h("div", { class: "piece" },
    h("span", { class: "part-label" }, PART_NAMES[p.part]),
    h("div", { class: "piece-main" },
      h("div", { class: "row" },
        h("span", { class: `piece-name ${rarityClass(p.rarity)}` }, pieceName(p)),
        ARMOR_PARTS.includes(p.part) ? h("span", { class: "muted small" }, tr("防{n}", { n: p.defense })) : null,
        h("span", { class: "grow" }),
        ctx.mode === "search" ? h("span", { class: "acts" }, pieceActions(p)) : null),
      skills ? h("div", { class: "muted small" }, skills) : null,
      decoItems.length ? h("div", { class: "decos" }, decoItems) : null,
      p.alts?.length ? h("details", { class: "alts" }, h("summary", null, tr("同等替代 {n} 件", { n: p.alts.length })), p.alts.map((a) => pieceName({ ...a, source: p.source, part: p.part })).join(tr("、"))) : null));
}

function skillTotalRow(s, tm, analyzable) {
  const sk = M.skill.get(s.skill);
  if (!sk) return null;
  const t = tm.get(s.skill);
  const rank = sk.ranks.find((r) => r.level === s.level);
  return h("div", { class: `skill-total${t ? "" : " untargeted"}`, title: rankDesc(s.skill, s.level) },
    h("span", { class: "nm" }, h("span", { class: `kind-dot kind-${sk.kind}` }), sk.name),
    h("div", { class: "pips" }, Array.from({ length: sk.maxLevel }, (_, k) => h("span", {
      class: `pip${k < s.level ? " on" : ""}${t && k + 1 === t.level ? " target" : ""}`,
    }))),
    h("span", { class: "lvl" }, `Lv${s.level}`),
    isSetSkill(sk) ? h("span", { class: "muted small" }, `${tr("{n}件", { n: s.pieces })}${rank?.name ? " · " + rank.name : ""}`) : null,
    t && s.level < t.level ? (analyzable
      ? h("button", { class: `pill why ${cellClass(s.level, t)}`, title: tr("分析原因"), onClick: () => openShortfall(s.skill, analyzable) }, tr("目标{n} · 为什么？", { n: t.level }))
      : h("span", { class: `pill ${cellClass(s.level, t)}` }, tr("目标{n}", { n: t.level }))) : null);
}

function craftList(b) {
  const decos = new Map();
  for (const p of b.pieces) for (const id of [...p.decos, ...p.weaponDecos]) if (id) decos.set(id, (decos.get(id) ?? 0) + 1);
  const decoRows = [...decos].map(([id, n]) => ({ d: M.deco.get(id), n })).filter((x) => x.d)
    .sort((a, b) => b.d.size - a.d.size || b.n - a.n || a.d.name.localeCompare(b.d.name, LANG));
  return [
    h("div", { class: "dsec" }, h("h4", null, tr("装备")),
      b.pieces.filter((p) => p.source !== "none").map((p) => h("div", { class: "craft-row" },
        h("span", { class: "part-label" }, PART_NAMES[p.part]), h("span", { class: rarityClass(p.rarity) }, pieceName(p))))),
    h("div", { class: "dsec" }, h("h4", null, tr("装饰品 {n} 颗", { n: [...decos.values()].reduce((a, b) => a + b, 0) })),
      decoRows.length ? decoRows.map(({ d, n }) => h("div", { class: "craft-row" },
        slotIcon(d.size, d.kind === "weapon", true), h("span", { class: "grow" }, d.name), h("span", { class: "muted small" }, skillsText(d.skills)), h("b", null, `×${n}`)))
        : h("div", { class: "muted" }, tr("不需要装饰品"))),
  ];
}

// buildCard renders a build as text with box-drawing borders, for pasting
// into chats. Chinese labels are two characters and indents use ideographic
// spaces, so columns stay aligned in proportional fonts; other languages pad
// with plain spaces. Nothing is drawn on the right edge, where widths cannot
// be predicted.
function buildCard(e) {
  const b = e.build;
  const cjk = LANG.startsWith("zh");
  const L = { skills: tr("技能"), def: tr("防御"), res: tr("耐性"), free: tr("空孔"), note: tr("备注") };
  const width = cjk ? 2 : Math.max(...[...Object.values(L), ...Object.values(PART_NAMES)].map((x) => x.length));
  const label = (x) => (cjk ? x + "　" : x.padEnd(width + 1));
  const pad = (cjk ? "　" : " ").repeat(width + 1);
  const sep = cjk ? "　" : "  ";
  const rule = "━".repeat(16);
  const out = [`┏━ ${e.name}`, `┣${rule}`];
  const row = (name, items, perLine) => {
    for (let i = 0; i < items.length; i += perLine) {
      out.push(`┃ ${i ? pad : label(name)}${items.slice(i, i + perLine).join(sep)}`);
    }
  };
  for (const p of b.pieces) {
    if (p.source === "none") continue;
    const own = p.source.startsWith("custom") ? pieceSkills(p) : "";
    out.push(`┃ ${label(PART_NAMES[p.part])}${pieceName(p)}${own ? tr("（{x}）", { x: own }) : ""}`);
    const decos = [...p.decos, ...p.weaponDecos].filter(Boolean).map((id) => M.deco.get(id)?.name).filter(Boolean);
    if (decos.length) out.push(`┃ ${pad}└ ${decos.join(tr("、"))}`);
  }
  out.push(`┣${rule}`);
  row(L.skills, b.skills.filter((s) => s.level > 0).map((s) => nameLv(skillName(s.skill), s.level)), 4);
  out.push(`┃ ${label(L.def)}${b.defense}`);
  out.push(`┃ ${label(L.res)}${b.res.map((v, i) => nameLv(RES_NAMES[i], v)).join(" ")}`);
  const free = [
    b.freeArmor?.some(Boolean) ? `${tr("防具")} ${freeSlotsText(b.freeArmor)}` : null,
    b.freeWeapon?.some(Boolean) ? `${tr("武器")} ${freeSlotsText(b.freeWeapon)}` : null,
  ].filter(Boolean);
  if (free.length) out.push(`┃ ${label(L.free)}${free.join(sep)}`);
  if (e.note) out.push(`┃ ${label(L.note)}${e.note.replace(/\s*\n\s*/g, " ")}`);
  out.push(`┗${rule}`);
  return out.join("\n");
}

async function copyText(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    const area = h("textarea", { class: "copy-area", readonly: true, rows: Math.min(16, text.split("\n").length + 1) });
    area.value = text;
    openModal({
      title: tr("复制以下内容"), narrow: true,
      body: (el) => { el.append(area); requestAnimationFrame(() => { area.focus(); area.select(); }); },
      foot: (close) => [h("button", { class: "btn primary", onClick: close }, tr("关闭"))],
    });
  }
}

function shareMenu(anchor, e) {
  openMenu(anchor, [
    { label: h("span", null, tr("复制链接"), h("div", { class: "muted small" }, tr("打开后可查看、保存，或用同样的条件搜索"))), onClick: () => shareEntry(e) },
    { label: h("span", null, tr("复制文字"), h("div", { class: "muted small" }, tr("带边框的文字版，适合直接贴到聊天里"))), onClick: () => copyText(buildCard(e), tr("文字版已复制")) },
  ]);
}

// ---------- saved builds ----------

function defaultBuildName(b, targets) {
  const req = targets.filter((t) => t.required).slice(0, 3).map((t) => skillName(t.skill));
  const w = b.pieces[0]?.source !== "none" ? pieceName(b.pieces[0]) : "";
  return [w, req.join("·")].filter(Boolean).join(" ") || tr("我的配装");
}

// snapshotEntry captures a search result with the conditions that produced it.
// Custom pieces are copied so the entry survives later edits to them.
function snapshotEntry(b, name) {
  const build = structuredClone(b);
  for (const p of build.pieces) {
    if (p.source === "customCharm") { const c = U.customCharms.find((c) => c.key === p.key); if (c) p.skills = structuredClone(c.skills); }
    if (p.source === "customWeapon") { const c = U.customWeapons.find((c) => c.key === p.key); if (c) { p.skills = structuredClone(c.skills); p.setSkills = [...(c.setSkills || [])]; } }
  }
  const f = F();
  return {
    id: uid(), name, note: "", savedAt: Date.now(),
    build, targets: structuredClone(R.targets),
    criteria: [...f.criteria], weapons: structuredClone(f.weapons),
  };
}

function saveBuild(b) {
  askText(tr("配装名称"), defaultBuildName(b, R.targets), tr("保存"), (name) => {
    U.savedBuilds.unshift(snapshotEntry(b, name));
    persist();
    render();
    toast(tr("已保存到「我的配装」"));
  });
}

// ---------- share links ----------

// A share link carries one entry (build plus search conditions), deflated and
// base64url-encoded in the URL fragment. Names that the game data can supply
// are dropped and restored on load.

function toShare(e) {
  const pieces = e.build.pieces.map((p) => {
    const q = { ...p };
    delete q.alts;
    if (!p.source.startsWith("custom") && p.source !== "none") delete q.name;
    return q;
  });
  const customWeapons = (e.weapons || []).filter((r) => r.key).map((r) => U.customWeapons.find((c) => c.key === r.key) ?? e.customWeapons?.find((c) => c.key === r.key)).filter(Boolean);
  const build = { ...e.build, pieces };
  delete build.score;
  return { v: 1, name: e.name, note: e.note || "", build, targets: e.targets, criteria: e.criteria, weapons: e.weapons, customWeapons };
}

function fromShare(x) {
  if (x?.v !== 1 || !Array.isArray(x.build?.pieces)) throw new Error("bad share");
  return { id: "shared", name: x.name || tr("分享的配装"), note: x.note || "", savedAt: Date.now(), build: x.build,
    targets: x.targets || [], criteria: x.criteria, weapons: x.weapons, customWeapons: x.customWeapons || [] };
}

async function streamBytes(bytes, transform) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(transform)).arrayBuffer());
}

async function encodeShare(obj) {
  const bytes = await streamBytes(new TextEncoder().encode(JSON.stringify(obj)), new CompressionStream("deflate-raw"));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function decodeShare(code) {
  const bin = atob(code.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(await streamBytes(bytes, new DecompressionStream("deflate-raw"))));
}

async function shareEntry(e) {
  let url;
  try {
    url = `${location.origin}${location.pathname}?lang=${LANG}#b=${await encodeShare(toShare(e))}`;
  } catch (err) {
    return toast(tr("生成链接失败：{err}", { err: err.message }));
  }
  copyText(url, tr("分享链接已复制"));
}

// openSharedFromURL shows a build shared through the URL fragment.
async function openSharedFromURL() {
  const m = location.hash.match(/^#b=([\w-]+)/);
  if (!m) return false;
  history.replaceState(null, "", location.pathname + location.search);
  try {
    R.shared = fromShare(await decodeShare(m[1]));
    R.savedActive = R.shared.id;
    go("saved");
  } catch {
    toast(tr("分享链接无效"));
  }
  return true;
}

function renderSavedPage() {
  const list = R.shared ? [R.shared, ...U.savedBuilds] : U.savedBuilds;
  if (!list.find((e) => e.id === R.savedActive)) R.savedActive = list[0]?.id ?? null;
  const active = list.find((e) => e.id === R.savedActive);
  const fileInput = h("input", { type: "file", accept: ".json,application/json", style: { display: "none" }, onChange: importSaved });
  const left = h("aside", { class: "panel saved-list" },
    h("div", { class: "block-head", style: { padding: "12px 12px 0" } },
      h("h2", null, tr("我的配装")),
      h("div", { class: "row gap4" },
        h("button", { class: "link", onClick: () => fileInput.click() }, tr("导入")),
        h("button", { class: "link", title: tr("导出配装、技能组合、自定义护石和武器"), onClick: exportSaved }, tr("导出")), fileInput)),
    list.length ? h("div", { class: "saved-items" }, list.map((e) => savedCard(e, e.id === R.savedActive)))
      : h("div", { class: "empty" }, tr("还没有保存的配装。"), h("br"), tr("在搜索结果中点「保存配装」。")));
  const right = h("section", { class: "panel detail" }, active ? savedDetail(active) : null);
  return h("div", { class: "layout two" }, left, right);
}

function savedCard(e, on) {
  const b = e.build;
  const lv = new Map(b.skills.map((s) => [s.skill, s.level]));
  const req = e.targets.filter((t) => t.required);
  const met = req.every((t) => (lv.get(t.skill) ?? 0) >= reqLevel(t));
  const shared = e === R.shared;
  return h("div", { class: `saved-card${on ? " active" : ""}${shared ? " shared" : ""}`, onClick: () => { R.savedActive = e.id; render(); } },
    h("div", { class: "row" }, h("span", { class: "grow name" }, e.name),
      h("span", { class: "muted small" }, shared ? tr("来自分享 · 未保存") : new Date(e.savedAt).toLocaleDateString(LANG))),
    h("div", { class: "muted small" }, pieceName(b.pieces[0]), ` · ${tr("防御 {n}", { n: b.defense })}`, met ? null : h("span", { class: "miss-text" }, tr(" · 未满足必须技能"))),
    h("div", { class: "small skill-line" }, e.targets.map((t) => `${skillName(t.skill)}${lv.get(t.skill) ?? 0}`).join(" ")),
    e.note ? h("div", { class: "muted small note-line" }, e.note) : null);
}

function sharedDetail(e) {
  return buildDetail(e.build, {
    mode: "saved", targets: e.targets, title: h("h3", null, e.name), share: () => e,
    actions: [
      h("button", { class: "btn primary", onClick: () => {
        const saved = { ...e, id: uid(), savedAt: Date.now() };
        U.savedBuilds.unshift(saved);
        R.shared = null;
        R.savedActive = saved.id;
        persist(); render();
        toast(tr("已保存到「我的配装」"));
      } }, tr("保存")),
      h("button", { class: "btn", title: tr("载入这套配装的武器、技能和排序，重新搜索"), onClick: () => loadSavedConditions(e) }, tr("用此条件搜索")),
      h("button", { class: "btn", onClick: () => { R.shared = null; render(); } }, tr("关闭")),
    ],
    extra: e.note ? h("div", { class: "muted" }, e.note) : null,
  });
}

function savedDetail(e) {
  if (e === R.shared) return sharedDetail(e);
  const title = h("input", { type: "text", class: "title-input", value: e.name, title: tr("点击重命名"),
    onChange: (ev) => { e.name = ev.target.value.trim() || e.name; persist(); render(); } });
  const note = h("textarea", { class: "note", placeholder: tr("备注"), rows: 2,
    onChange: (ev) => { e.note = ev.target.value; persist(); } });
  note.value = e.note || "";
  return buildDetail(e.build, {
    mode: "saved", targets: e.targets, title, share: () => e,
    actions: [
      h("button", { class: "btn", title: tr("载入当时的武器、技能和排序，重新搜索"), onClick: () => loadSavedConditions(e) }, tr("用此条件搜索")),
      h("button", { class: "btn danger", onClick: () => askConfirm(tr("删除「{name}」？", { name: e.name }), tr("删除"), () => {
        U.savedBuilds = U.savedBuilds.filter((x) => x.id !== e.id);
        persist(); render();
      }) }, tr("删除")),
    ],
    extra: h("div", null, h("div", { class: "muted small saved-meta" }, tr("保存于 {date}", { date: new Date(e.savedAt).toLocaleString(LANG) })), note),
  });
}

function loadSavedConditions(e) {
  const f = F();
  for (const c of e.customWeapons || []) if (!U.customWeapons.some((x) => x.key === c.key)) U.customWeapons.push(structuredClone(c));
  f.skills = structuredClone(e.targets);
  if (e.criteria) f.criteria = [...e.criteria];
  if (e.weapons) f.weapons = structuredClone(e.weapons);
  persist();
  go("search");
  scheduleSearch(0);
  toast(tr("已载入「{name}」的搜索条件", { name: e.name }));
}

// Backups hold everything a user creates; search settings are left out.
const BACKUP_LISTS = { savedBuilds: "id", presets: "name", customCharms: "key", customWeapons: "key" };

function exportSaved() {
  const data = Object.fromEntries(Object.keys(BACKUP_LISTS).map((k) => [k, U[k]]));
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = h("a", { href: URL.createObjectURL(blob), download: `mhwilds-loadout-backup-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href));
}

// importSaved merges a backup, skipping entries that already exist.
async function importSaved(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (Array.isArray(data)) data.savedBuilds = data; // bare list of saved builds
    let n = 0;
    for (const [k, id] of Object.entries(BACKUP_LISTS)) {
      if (!Array.isArray(data[k])) continue;
      const have = new Set(U[k].map((e) => e[id]));
      const added = data[k].filter((e) => e && e[id] != null && !have.has(e[id]) && (k !== "savedBuilds" || e.build?.pieces));
      U[k].push(...added);
      n += added.length;
    }
    persist(); render();
    toast(n ? tr("已导入 {n} 项", { n }) : tr("没有新内容"));
  } catch (e) {
    toast(tr("导入失败：{err}", { err: e.message }));
  }
}

// ---------- inventory & settings ----------

function renderInventory() {
  return h("div", { class: "inventory" },
    invSettings(), invCustomCharms(), invCustomWeapons(), invCharms(), invDecos(), invExcludedArmor());
}

function invSection(title, sub, action, ...content) {
  return h("section", { class: "inv-section" },
    h("div", { class: "block-head" }, h("div", null, h("h2", null, title), sub ? h("div", { class: "muted small" }, sub) : null), action ?? null),
    ...content);
}

function toggleRow(label, sub, checked, onChange) {
  return h("label", { class: "switch" }, h("span", null, label, sub ? h("div", { class: "muted small" }, sub) : null),
    h("input", { type: "checkbox", checked, onChange: (e) => onChange(e.target.checked) }));
}

function invSettings() {
  const f = F();
  return invSection(tr("搜索设置"), null, null,
    toggleRow(tr("极限强化"), tr("稀有度5：前3个孔位+1；稀有度6：前2个孔位+1（无孔视为0级，上限3级）"), f.transcend, (v) => { f.transcend = v; changed(); }),
    h("div", { class: "switch" }, h("span", null, tr("最低防具稀有度"), h("div", { class: "muted small" }, tr("过滤低稀有度防具；固定的装备不受影响"))),
      h("select", { onChange: (e) => { f.minRarity = Number(e.target.value); changed(); } },
        [[0, tr("全部")], [5, tr("5+（上位）")], [7, "7+"], [8, "8"]].map(([v, n]) => h("option", { value: v, selected: f.minRarity === v }, n)))),
    h("div", { class: "switch" }, h("span", null, tr("结果数量"), h("div", { class: "muted small" }, tr("每次搜索最多显示的配装数"))),
      h("input", { type: "number", min: 1, max: 200, value: f.maxResults, style: { width: "80px" },
        onChange: (e) => { f.maxResults = Math.max(1, Math.min(200, Number(e.target.value) || 30)); changed(); } })));
}

function charmSlotsDesc(c) {
  return [...(c.slots || []).filter((s) => s > 0).map((s) => tr("防{n}", { n: s })), ...(c.weaponSlots || []).filter((s) => s > 0).map((s) => tr("武{n}", { n: s }))].join(" ") || tr("无孔");
}

function invCustomCharms() {
  return invSection(tr("自定义护石"), tr("勾选的护石参与搜索"),
    h("button", { class: "btn", onClick: () => editCustomCharm(null) }, tr("新建")),
    U.customCharms.length ? U.customCharms.map((c) => h("div", { class: "list-row" },
      h("input", { type: "checkbox", checked: c.enabled !== false, onChange: (e) => { c.enabled = e.target.checked; changed(); } }),
      h("div", { class: "grow" }, h("div", null, c.name || tr("自定义护石")), h("div", { class: "meta" }, skillsText(c.skills) || tr("无技能"), " · ", charmSlotsDesc(c))),
      h("button", { class: "btn tiny", onClick: () => editCustomCharm(c.key) }, tr("编辑"))))
      : null);
}

function invCustomWeapons() {
  return invSection(tr("自定义武器"), tr("在「选择武器」的「自定义」中选用"),
    h("button", { class: "btn", onClick: () => editCustomWeapon(null) }, tr("新建")),
    U.customWeapons.length ? U.customWeapons.map((c) => {
      const info = weaponRefInfo({ key: c.key });
      return h("div", { class: "list-row" },
        h("div", { class: "grow" }, h("div", { class: "row" }, info.name, slotIcons(info.slots, true)), h("div", { class: "meta" }, info.skills || tr("无技能"))),
        h("button", { class: "btn tiny", onClick: () => editCustomWeapon(c.key) }, tr("编辑")));
    }) : null);
}

function invCharms() {
  const f = F();
  let q = "";
  const listEl = h("div", { class: "checklist" });
  const draw = () => {
    const excl = new Set(f.excludeCharms);
    listEl.replaceChildren(...D.charms.filter((c) => matches(q, c.name, c.nameEn, ...c.skills.map((s) => skillName(s.skill)))).map((c) =>
      h("label", { class: `check-item${excl.has(c.id) ? "" : " on"}` },
        h("input", { type: "checkbox", checked: !excl.has(c.id), onChange: (e) => {
          if (e.target.checked) f.excludeCharms = f.excludeCharms.filter((x) => x !== c.id); else f.excludeCharms.push(c.id);
          persist(); scheduleSearch(); draw();
        } }), h("span", { class: rarityClass(c.rarity) }, c.name), h("span", { class: "muted small" }, skillsText(c.skills)))));
  };
  draw();
  return invSection(tr("可制作护石"), tr("取消勾选 = 未拥有"), null,
    toggleRow(tr("使用可制作护石"), null, f.useCharms, (v) => { f.useCharms = v; changed(); }),
    h("input", { type: "search", placeholder: tr("搜索护石 / 技能"), class: "inv-search", onInput: (e) => { q = e.target.value; draw(); } }),
    listEl);
}

function invDecos() {
  const f = F();
  let q = "", kind = "armor";
  const listEl = h("div", { class: "checklist" });
  const tabs = h("div", { class: "tabs" });
  const drawTabs = () => tabs.replaceChildren(...[["armor", tr("防具珠")], ["weapon", tr("武器珠")]].map(([k, n]) =>
    h("button", { class: `tab${kind === k ? " on" : ""}`, onClick: () => { kind = k; drawTabs(); draw(); } }, n)));
  const draw = () => {
    const excl = new Set(f.excludeDecos);
    listEl.replaceChildren(...D.decorations.filter((d) => d.kind === kind && matches(q, d.name, d.nameEn, ...d.skills.map((s) => skillName(s.skill))))
      .sort((a, b) => a.size - b.size || a.name.localeCompare(b.name, LANG))
      .map((d) => h("label", { class: `check-item${excl.has(d.id) ? "" : " on"}`, title: skillsText(d.skills) },
        h("input", { type: "checkbox", checked: !excl.has(d.id), onChange: (e) => {
          if (e.target.checked) f.excludeDecos = f.excludeDecos.filter((x) => x !== d.id); else f.excludeDecos.push(d.id);
          persist(); scheduleSearch(); draw();
        } }), slotIcon(d.size, d.kind === "weapon"), h("span", { class: "ellipsis grow" }, d.name),
        excl.has(d.id) ? null : h("input", {
          type: "number", class: "count", min: 1, max: 99, placeholder: "∞", title: tr("拥有数量，留空表示足够多"),
          value: f.decoCounts[d.id] ?? "",
          onChange: (e) => {
            const n = Math.floor(Number(e.target.value));
            if (n >= 1) f.decoCounts[d.id] = Math.min(n, 99); else delete f.decoCounts[d.id];
            persist(); scheduleSearch(); draw();
          },
        }))));
  };
  drawTabs();
  draw();
  return invSection(tr("装饰品"), tr("取消勾选 = 未拥有；数量留空 = 足够多"),
    f.excludeDecos.length || Object.keys(f.decoCounts).length ? h("button", { class: "btn", onClick: () => { f.excludeDecos = []; f.decoCounts = {}; changed(); } }, tr("全部恢复")) : null,
    h("div", { class: "row", style: { marginBottom: "8px" } }, tabs, h("input", { type: "search", placeholder: tr("搜索装饰品 / 技能"), class: "inv-search grow", onInput: (e) => { q = e.target.value; draw(); } })),
    listEl);
}

function invExcludedArmor() {
  const f = F();
  return invSection(tr("已排除的防具"), null,
    f.excludeArmor.length ? h("button", { class: "btn", onClick: () => { f.excludeArmor = []; changed(); } }, tr("全部恢复")) : null,
    f.excludeArmor.length ? h("div", { class: "chips" }, f.excludeArmor.map((id) => M.armor.get(id)).filter(Boolean).map((a) =>
      h("span", { class: "chip excl" }, `${PART_NAMES[a.part]} · ${a.name}`, h("button", { class: "chip-x", onClick: () => { f.excludeArmor = f.excludeArmor.filter((x) => x !== a.id); changed(); } }, "✕"))))
      : null);
}

// ----- custom item editors -----

function findSkillByName(name, kinds) {
  return D.skills.find((s) => kinds.includes(s.kind) && (s.name === name || s.nameEn === name));
}

// skillListEditor edits a [{skill, level}] array in place.
function skillListEditor(list, kinds, maxItems) {
  const wrap = h("div");
  const dl = `dl-${uid()}`;
  const draw = () => {
    wrap.replaceChildren(h("datalist", { id: dl }, D.skills.filter((s) => kinds.includes(s.kind)).map((s) => h("option", { value: s.name }))),
      ...list.map((s, i) => {
        const sk = M.skill.get(s.skill);
        return h("div", { class: "row", style: { marginBottom: "6px" } },
          h("input", { type: "text", list: dl, value: sk?.name ?? "", class: "grow", placeholder: tr("输入技能名"),
            onChange: (e) => { const f = findSkillByName(e.target.value, kinds); if (f) { s.skill = f.id; s.level = Math.min(s.level || 1, f.maxLevel); } draw(); } }),
          h("select", { onChange: (e) => { s.level = Number(e.target.value); } },
            Array.from({ length: sk?.maxLevel ?? 1 }, (_, k) => h("option", { value: k + 1, selected: s.level === k + 1 }, `Lv${k + 1}`))),
          h("button", { class: "icon-btn", onClick: () => { list.splice(i, 1); draw(); } }, "✕"));
      }), list.length < maxItems ? h("button", { class: "btn tiny", onClick: () => { list.push({ skill: 0, level: 1 }); draw(); } }, tr("添加技能")) : null);
  };
  draw();
  return wrap;
}

function slotSelect(value, onChange) {
  return h("select", { onChange: (e) => onChange(Number(e.target.value)) },
    [0, 1, 2, 3].map((v) => h("option", { value: v, selected: v === value }, v ? tr("{n}级", { n: v }) : tr("无"))));
}

function editCustomWeapon(key, after) {
  const orig = U.customWeapons.find((c) => c.key === key);
  const w = orig ? structuredClone(orig) : { key: uid(), name: "", slots: [3, 3, 3], skills: [], setSkills: [] };
  const sets = w.setSkills.map((id) => ({ skill: id, level: 1 }));
  openModal({
    title: orig ? tr("编辑自定义武器") : tr("新建自定义武器"), narrow: true,
    body: (el) => el.append(h("div", { class: "form-grid" },
      h("span", { class: "muted" }, tr("名称")), h("input", { type: "text", value: w.name, placeholder: tr("例如：巨戟太刀"), onInput: (e) => { w.name = e.target.value; } }),
      h("span", { class: "muted" }, tr("武器孔位")), h("div", { class: "row" }, [0, 1, 2].map((i) => slotSelect(w.slots[i] ?? 0, (v) => { w.slots[i] = v; }))),
      h("span", { class: "muted" }, tr("武器技能")), skillListEditor(w.skills, ["weapon"], 6),
      h("span", { class: "muted", title: tr("例如巨戟强化附带的系列/组合技能，每个计为1件") }, tr("系列/组合")), skillListEditor(sets, ["set", "group"], 3))),
    foot: (close) => [
      orig ? h("button", { class: "btn danger", onClick: () => {
        U.customWeapons = U.customWeapons.filter((c) => c.key !== key);
        F().weapons = F().weapons.filter((r) => r.key !== key);
        changed(); close(); after?.();
      } }, tr("删除")) : null,
      h("button", { class: "btn primary", onClick: () => {
        w.skills = w.skills.filter((s) => s.skill);
        w.setSkills = sets.filter((s) => s.skill).map((s) => s.skill);
        if (orig) Object.assign(orig, w); else { U.customWeapons.push(w); F().weapons.push({ key: w.key }); }
        changed(); close(); after?.();
      } }, tr("保存")),
    ],
  });
}

function editCustomCharm(key) {
  const orig = U.customCharms.find((c) => c.key === key);
  const c = orig ? structuredClone(orig) : { key: uid(), name: "", skills: [], slots: [], weaponSlots: [], enabled: true };
  const rows = [...(c.slots || []).map((l) => ({ type: "a", level: l })), ...(c.weaponSlots || []).map((l) => ({ type: "w", level: l }))];
  while (rows.length < 3) rows.push({ type: "a", level: 0 });
  openModal({
    title: orig ? tr("编辑自定义护石") : tr("新建自定义护石"), narrow: true,
    body: (el) => el.append(h("div", { class: "form-grid" },
      h("span", { class: "muted" }, tr("名称")), h("input", { type: "text", value: c.name, placeholder: tr("例如：盛世护石 弱特2"), onInput: (e) => { c.name = e.target.value; } }),
      h("span", { class: "muted" }, tr("技能")), skillListEditor(c.skills, ["armor", "weapon"], 3),
      h("span", { class: "muted" }, tr("孔位")), h("div", null, rows.map((r) => h("div", { class: "row", style: { marginBottom: "4px" } },
        h("select", { onChange: (e) => { r.type = e.target.value; } },
          h("option", { value: "a", selected: r.type === "a" }, tr("防具孔")), h("option", { value: "w", selected: r.type === "w" }, tr("武器孔"))),
        slotSelect(r.level, (v) => { r.level = v; })))))),
    foot: (close) => [
      orig ? h("button", { class: "btn danger", onClick: () => { U.customCharms = U.customCharms.filter((x) => x.key !== key); changed(); close(); } }, tr("删除")) : null,
      h("button", { class: "btn primary", onClick: () => {
        c.skills = c.skills.filter((s) => s.skill);
        c.slots = rows.filter((r) => r.type === "a" && r.level > 0).map((r) => r.level);
        c.weaponSlots = rows.filter((r) => r.type === "w" && r.level > 0).map((r) => r.level);
        if (orig) Object.assign(orig, c); else U.customCharms.push(c);
        changed(); close();
      } }, tr("保存")),
    ],
  });
}

// ---------- icons ----------

// Stroke icons, drawn on a 24×24 grid in the current text color.
const ICONS = {
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  auto: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/>',
  light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  dark: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
};

function icon(name) {
  const el = h("span", { class: "icon" });
  el.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return el;
}

// ---------- theme ----------

const THEME_KEY = "mhwilds-loadout-theme";
const THEMES = [["auto", tr("跟随系统")], ["light", tr("浅色")], ["dark", tr("深色")]];
const lightQuery = matchMedia("(prefers-color-scheme: light)");

function themePref() {
  try { return localStorage.getItem(THEME_KEY) || "auto"; } catch { return "auto"; }
}

// applyTheme sets the page theme from the saved choice; "auto" follows the browser.
function applyTheme() {
  const pref = themePref();
  const theme = pref === "auto" ? (lightQuery.matches ? "light" : "dark") : pref;
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === "light" ? "#ffffff" : "#111418";
}

function setTheme(pref) {
  try { localStorage.setItem(THEME_KEY, pref); } catch {}
  applyTheme();
  renderTop();
}

function renderTop() {
  const cur = LANGS.find((l) => l.code === LANG);
  const pref = themePref();
  document.getElementById("topRight").replaceChildren(
    h("button", { class: "theme-btn", title: tr("外观"), onClick: (e) => openMenu(e.currentTarget, THEMES.map(([k, name]) => ({
      label: h("span", { class: `row${k === pref ? " on" : ""}` }, icon(k), name),
      onClick: () => setTheme(k),
    }))) }, icon(pref)),
    h("button", { class: "lang-btn", title: "Language / 语言 / 語言", onClick: (e) => openMenu(e.currentTarget, LANGS.map((l) => ({
      label: h("span", { class: l.code === LANG ? "on" : "" }, l.name),
      onClick: () => switchLang(l.code),
    }))) }, icon("globe"), h("span", { class: "long" }, cur.name), h("span", { class: "short" }, cur.short), " ▾"),
    h("button", { class: "link", onClick: startTour }, tr("教程")),
    h("button", { class: "link", onClick: openAbout, title: tr("数据版本与致谢") }, tr("关于")));
}

// switchLang reloads the page in another language; names in the game data
// come with the language's data file.
function switchLang(code) {
  if (code === LANG) return;
  try { localStorage.setItem(LANG_KEY, code); } catch {}
  const u = new URL(location.href);
  u.searchParams.set("lang", code);
  location.href = u.href;
}

// ---------- about ----------

function openAbout() {
  const m = D.meta || {};
  const a = (href, text) => h("a", { href, target: "_blank", rel: "noopener" }, text);
  openModal({
    title: tr("关于荒野配装器"), narrow: true,
    body: (el) => el.append(h("div", { class: "about" },
      h("img", { class: "about-icon cat-art", src: "cat.png", alt: "" }),
      h("p", null, tr("在你设定的条件下找出最优配装：先满足所有「必须」技能，再按排序依据逐项比较。")),
      h("h4", null, tr("数据版本")),
      h("p", null, m.fetched
        ? tr("游戏版本 Ver.{v}，数据更新于 {date}。", { v: m.gameVersion || "?", date: m.fetched })
        : tr("游戏版本 Ver.{v}。", { v: m.gameVersion || "?" }), " ",
        tr("游戏更新后，新增的装备和调整可能尚未收录。")),
      h("h4", null, tr("你的数据")),
      h("p", null, store.server
        ? tr("设置和保存的配装存放在本地的 data/user.json。")
        : tr("设置和保存的配装只存放在这台设备的浏览器里，清除浏览器数据会将其删除。可在「我的配装」中导出备份，也可用来转移到其他设备。")),
      REPO_URL ? [h("h4", null, tr("源代码")), h("p", null, a(REPO_URL, REPO_URL.replace(/^https:\/\//, "")))] : null,
      h("h4", null, tr("致谢")),
      h("p", null, tr("游戏数据来自 "), a("https://docs.wilds.mhdb.io", tr("MHDB（Monster Hunter DB）")), tr("，由社区从游戏文件中整理。")),
      h("p", null, tr("设计灵感来自 "), a("https://wilds.bmon.tw", tr("bmon 的荒野配装器")), tr("。")),
      h("h4", null, tr("版权")),
      h("p", { class: "muted" }, tr("《怪物猎人荒野》（Monster Hunter Wilds）及其中的名称、文字和数据版权归 CAPCOM 所有。本工具为非官方的免费粉丝作品，与 CAPCOM 无关。")))),
    foot: (close) => [
      h("button", { class: "btn", onClick: () => { close(); startTour(); } }, tr("查看教程")),
      h("button", { class: "btn primary", onClick: close }, tr("关闭")),
    ],
  });
}

// ---------- tutorial ----------

// The tutorial's example: a bow with Weakness Exploit 5, Critical Boost 5
// (3 required), Agitator and Critical Eye.
const EXAMPLE = { weapon: 1068, skills: [[57, 5, 5], [22, 5, 3], [144, 5, 0], [3, 5, 0]] };

// loadExample fills an empty search with the example so every tour step has
// something to point at. It reports whether anything was loaded.
function loadExample() {
  const f = F();
  if (f.skills.length) return false;
  if (M.weapon.has(EXAMPLE.weapon) && !f.weapons.length) f.weapons = [{ id: EXAMPLE.weapon }];
  for (const [id, level, req] of EXAMPLE.skills) {
    const sk = M.skill.get(id);
    if (!sk) continue;
    const t = { skill: sk.id };
    setLevels(t, Math.min(req, sk.maxLevel), Math.min(level, sk.maxLevel));
    f.skills.push(t);
  }
  changed();
  return true;
}

const demoBoxes = (states) => h("span", { class: "lvboxes demo" }, states.map((st, i) => h("span", { class: `lvbox ${st}` }, i + 1)));

const TOUR = [
  {
    target: "#q", title: tr("设定条件"),
    body: (loaded) => [loaded ? tr("已填好一个示例，教程结束后会清空。") : null,
      tr("选择武器（可多选，搜索会挑出最合适的一把），再输入技能名添加，中文或英文都可以。")],
  },
  {
    target: () => document.querySelector(`#q .skill-row[data-skill="${EXAMPLE.skills[1][0]}"]`) || document.querySelector("#q .skill-row"),
    title: tr("设定等级"),
    body: [
      h("div", { class: "tour-row" }, demoBoxes(["req", "req", "req", "opt", "opt"]), tr("必须3 · 追加至5")),
      h("div", null, h("b", { class: "c-req" }, tr("红色")), tr(" 必须达到，"), h("b", { class: "c-opt" }, tr("金色")), tr(" 尽量提高，灰色不需要。点击方块切换。")),
      h("div", { class: "muted" }, tr("越靠上的技能越优先，拖动 ⋮⋮ 调整顺序。")),
    ],
  },
  { target: "#r .results-head", title: tr("比较结果"), body: tr("满足全部红色要求后，配装按「排序」逐项比较，点「调整」可加入防御力等。结果随条件实时更新，点一行查看详情。") },
  { target: "#d .dsec", title: tr("调整与保存"), body: tr("每件装备都可以「固定」或「排除」，搜索会立即重算。满意后「保存配装」或「分享」。右上角「教程」可随时重看。") },
];

let closeTour = null;

// offerTour asks first-time visitors whether they want the tutorial.
function offerTour() {
  const done = (start) => {
    card.remove();
    U.tourSeen = true;
    persist();
    if (start) startTour();
  };
  const card = h("div", { class: "tour-offer" },
    h("div", { class: "tour-offer-title" }, tr("第一次使用？")),
    h("div", { class: "muted" }, tr("花一分钟看看怎么用（{n} 步）。之后也可以点右上角「教程」。", { n: TOUR.length })),
    h("div", { class: "tour-foot" },
      h("span", { class: "grow" }),
      h("button", { class: "btn", onClick: () => done(false) }, tr("不用了")),
      h("button", { class: "btn primary", onClick: () => done(true) }, tr("开始教程"))));
  document.body.append(card);
}

function startTour() {
  document.querySelector(".tour-offer")?.remove();
  closeTour?.();
  if (R.page !== "search") go("search");
  const before = F().skills.length ? null : structuredClone(F());
  const loaded = loadExample();
  let i = 0, frame = 0;
  const spot = h("div", { class: "tour-spot" });
  const pop = h("div", { class: "tour-pop" });
  const root = h("div", { class: "tour" }, spot, pop);
  document.body.append(root);

  const find = () => {
    const t = TOUR[i].target;
    const el = typeof t === "function" ? t() : document.querySelector(t);
    return el && el.getClientRects().length ? el : null;
  };
  // place follows the target every frame, since renders replace elements.
  const place = () => {
    frame = requestAnimationFrame(place);
    const el = find();
    const m = 12, pad = 6;
    const pw = Math.min(360, innerWidth - 2 * m), ph = pop.offsetHeight;
    pop.style.width = `${pw}px`;
    root.classList.toggle("dim", !el);
    if (!el) {
      spot.style.display = "none";
      pop.style.left = `${(innerWidth - pw) / 2}px`;
      pop.style.top = `${Math.max(m, (innerHeight - ph) / 2)}px`;
      return;
    }
    const r = el.getBoundingClientRect();
    Object.assign(spot.style, { display: "block", left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + 2 * pad}px`, height: `${r.height + 2 * pad}px` });
    let top = r.bottom + pad + 10, left = Math.min(Math.max(m, r.left), innerWidth - pw - m);
    if (top + ph > innerHeight - m) top = r.top - pad - 10 - ph;
    if (top < m) {
      top = Math.min(Math.max(m, r.top), innerHeight - ph - m);
      left = r.right + pad + 12 + pw <= innerWidth - m ? r.right + pad + 12 : Math.max(m, r.left - pad - 12 - pw);
    }
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  };
  const show = (n) => {
    if (n >= TOUR.length) return finish();
    i = Math.max(0, n);
    const step = TOUR[i];
    find()?.scrollIntoView({ block: "nearest" });
    pop.replaceChildren(
      h("div", { class: "tour-count" }, `${i + 1} / ${TOUR.length}`),
      h("h3", null, step.title),
      h("div", { class: "tour-body" }, typeof step.body === "function" ? step.body(loaded) : step.body),
      h("div", { class: "tour-foot" },
        h("button", { class: "link", onClick: finish }, tr("跳过")),
        h("span", { class: "grow" }),
        i ? h("button", { class: "btn", onClick: () => show(i - 1) }, tr("上一步")) : null,
        h("button", { class: "btn primary", onClick: () => show(i + 1) }, i === TOUR.length - 1 ? tr("完成") : tr("下一步"))));
  };
  const onKey = (e) => {
    if (e.key === "Escape") finish();
    else if (e.key === "ArrowRight") show(i + 1);
    else if (e.key === "ArrowLeft") show(i - 1);
  };
  function finish() {
    cancelAnimationFrame(frame);
    root.remove();
    document.removeEventListener("keydown", onKey);
    closeTour = null;
    U.tourSeen = true;
    if (loaded) { U.form = before; changed(); } else persist();
  }
  closeTour = finish;
  document.addEventListener("keydown", onKey);
  // With a freshly loaded example, wait under a plain dim layer until its
  // results render, so the first step appears on a page that stays still.
  root.classList.add("dim");
  pop.style.visibility = "hidden";
  settled(loaded).then(() => {
    if (closeTour !== finish) return;
    pop.style.visibility = "";
    show(0);
    place();
  });
}

// settled resolves once the search has rendered a build, or after a timeout.
function settled(wait) {
  if (!wait) return Promise.resolve();
  const t0 = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      if ((!R.running && document.querySelector("#d .dsec")) || Date.now() - t0 > 5000) resolve();
      else setTimeout(check, 50);
    };
    check();
  });
}

// ---------- init ----------

// watchForUpdate offers a reload once a newly deployed version has taken over
// from the one that served this page.
function watchForUpdate() {
  const sw = navigator.serviceWorker;
  if (!sw?.controller) return; // first visit: nothing older is running
  sw.addEventListener("controllerchange", () => {
    if (document.querySelector(".update-notice")) return;
    const notice = h("div", { class: "update-notice", role: "status" },
      h("span", { class: "grow" }, tr("新版本已就绪")),
      h("button", { class: "btn primary", onClick: () => location.reload() }, tr("刷新")),
      h("button", { class: "icon-btn", title: tr("关闭"), onClick: () => notice.remove() }, "✕"));
    document.body.append(notice);
  });
}

async function init() {
  applyTheme();
  lightQuery.addEventListener("change", applyTheme);
  document.documentElement.lang = LANG;
  document.title = tr("怪物猎人荒野 · 配装器");
  document.querySelector(".brand-name").textContent = tr("荒野配装器");
  const data = fetch(`data-${LANG}.json?v=${BUILD}`).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); });
  if (HOSTED) {
    engine = wasmEngine;
    wasmEngine.start(data);
    watchForUpdate();
  }
  const [dataText, user] = await Promise.all([data, store.load()]);
  D = JSON.parse(dataText);
  for (const s of D.skills) M.skill.set(s.id, s);
  for (const a of D.armor) M.armor.set(a.id, a);
  for (const d of D.decorations) M.deco.set(d.id, d);
  for (const c of D.charms) M.charm.set(c.id, c);
  for (const w of D.weapons) M.weapon.set(w.id, w);
  U = user || {};
  U.form = { ...structuredClone(DEFAULT_FORM), ...(U.form || {}) };
  U.presets ??= [];
  U.customCharms ??= [];
  U.customWeapons ??= [];
  U.savedBuilds ??= [];
  renderTop();
  render();
  const shared = await openSharedFromURL();
  if (!U.tourSeen && !shared) offerTour();
  addEventListener("hashchange", openSharedFromURL);
  scheduleSearch(0);
  // Registered once the page is up, so caching the site for later visits
  // reuses what this visit downloaded instead of competing with it.
  if (HOSTED) {
    const register = () => navigator.serviceWorker?.register("sw.js").catch(() => {});
    wasmEngine.booted.then(register, register);
  }
}

init().catch((e) => {
  document.getElementById("page").replaceChildren(h("div", { class: "banner error" }, tr("加载数据失败："), String(e)));
});

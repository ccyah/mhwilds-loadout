// Service worker: caches the whole site so it opens without waiting on the
// network. Each build gets its own cache; files whose URLs carry the build
// hash never change, so they may come from the HTTP cache, while the rest are
// fetched fresh.
const BUILD = "__BUILD__";
const CACHE = `mhwilds-${BUILD}`;
const LOCALES = "__LOCALES__".split(",");
const VERSIONED = [
  "i18n.js", "app.js", "style.css", "worker.js", "wasm_exec.js", "solver.wasm.gz",
  ...LOCALES.map((l) => `data-${l}.json`),
].map((f) => `${f}?v=${BUILD}`);
const UNVERSIONED = ["./", "manifest.webmanifest", "icon-192.png", "icon-512.png", "cat.png"];

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll([...VERSIONED, ...UNVERSIONED.map((u) => new Request(u, { cache: "reload" }))]);
    // A CDN may briefly serve a page from another build than this worker.
    const page = await c.match("./");
    if (!(await page.text()).includes(BUILD)) throw new Error("page is from another build");
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith("mhwilds-") && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// A new deploy installs a new worker, so it shows from the next visit on.
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  const key = req.mode === "navigate" ? "./" : req;
  e.respondWith(caches.open(CACHE).then((c) => c.match(key)).then((hit) => hit || fetch(req)));
});

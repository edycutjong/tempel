// Tempel Service Worker: the per-card pin gate.
//
// The sponsor runtime fetches a linked peer's agent-manifest.json / lapak.network.json /
// links.json from the peer's URL and has no hash check of its own. Tempel verifies the card
// (signature, digest, expiry, revocation), expands the VERIFIED bundle itself (template v1)
// and pins those bytes here under the card's network URL. Then, for every mirror host:
//   - a pinned path            → served from the pin (the mirror receives 0 requests)
//   - /c/<id>/bundle.tpb       → passes through (it is only ever trusted by its signed digest)
//   - a revoked card's path    → 410 Gone
//   - anything else            → 403 (approval is per card, never per origin — A11)
// Pins are written only by a page message from this origin, acknowledged back (pin ack gate).
const PIN_CACHE = "tempel-pins-v1";
// Offline: the app shell, the sponsor runtime, the trust list, fonts and the demo deck are
// precached (list + content hash written by scripts/write-precache.mjs); revocation lists are
// network-first with a cached copy, marked "offline-copy" so the page refuses orders on it.
const PRECACHE_VERSION = "18a52cb94db4";
const SHELL_CACHE = `tempel-shell-${PRECACHE_VERSION}`;
const LIST_CACHE = "tempel-lists-v1";
const REVOCATION_PATH = /^\/api\/trust\/revocations\/[0-9a-f]{8}$/;
const MIRROR_HOSTS = new Set(["kartu.edycu.dev", "kartu-1.edycu.dev", "kartu-2.edycu.dev", "kartu-3.edycu.dev"]);
const REVOKED_KEY = "https://tempel.invalid/__revoked";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    try {
      const res = await fetch("/precache.json", { cache: "no-store" });
      if (res.ok) {
        const { files } = await res.json();
        const cache = await caches.open(SHELL_CACHE);
        // Per file, not addAll (all-or-nothing): one missing file must not leave the shell empty.
        const got = await Promise.allSettled(files.map(async (f) => {
          const r = await fetch(new Request(f, { cache: "reload" }));
          if (!r.ok) throw new Error(`${f} ${r.status}`);
          await cache.put(f, r);
        }));
        const failed = got.filter((g) => g.status === "rejected").map((g) => String(g.reason?.message || g.reason));
        if (failed.length) console.warn(`tempel sw: ${failed.length}/${files.length} offline files missing`, failed);
      }
    } catch { /* online-only until the next install */ }
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", (event) => event.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("tempel-shell-") && k !== SHELL_CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

function offlineCopy(res) {
  const h = new Headers(res.headers);
  h.set("x-tempel-cache", "offline-copy");
  // The page reads this header on a cross-origin (CORS) response too, so it must be exposed.
  h.set("access-control-expose-headers", "x-tempel-cache");
  h.set("access-control-allow-origin", "*");
  return res.blob().then((body) => new Response(body, { status: res.status, headers: h }));
}

// The page's own files: network first (fresh deploys win), the precached copy when offline.
async function shell(request, url) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const res = await fetch(request);
    // A scanned card's /K/<pointer> URL is never stored: it would grow the cache per card and keep
    // a record of every card scanned on this device. /K/* is the page itself (index.html, precached).
    if (res.ok && request.method === "GET" && !url.pathname.startsWith("/api/") && !/^\/K\//i.test(url.pathname)) cache.put(request, res.clone());
    return res;
  } catch (e) {
    const key = /^\/K\//i.test(url.pathname) || url.pathname === "/judge" ? "/index.html" : url.pathname === "/kartu" ? "/kartu.html" : url.pathname === "/" ? "/index.html" : url.pathname;
    const hit = await cache.match(key, { ignoreSearch: true });
    if (hit) return hit;
    throw e;
  }
}

async function revocationList(request) {
  const cache = await caches.open(LIST_CACHE);
  try {
    const res = await fetch(request);
    if (res.ok) await cache.put(request.url, res.clone());
    // A server error is an outage, not an answer: serve the last copy (marked, so ordering is refused)
    // rather than nothing — a revocation already fetched must not vanish because the store is down.
    if (res.status >= 500) {
      const hit = await cache.match(request.url);
      if (hit) return offlineCopy(hit);
    }
    return res;
  } catch (e) {
    const hit = await cache.match(request.url);
    if (hit) return offlineCopy(hit);
    throw e;
  }
}

async function revokedSet() {
  const cache = await caches.open(PIN_CACHE);
  const res = await cache.match(REVOKED_KEY);
  return new Set(res ? await res.json() : []);
}

async function saveRevoked(set) {
  const cache = await caches.open(PIN_CACHE);
  await cache.put(REVOKED_KEY, new Response(JSON.stringify([...set]), { headers: { "content-type": "application/json" } }));
}

function json(body, status = 200) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*", "x-tempel-pin": status === 200 ? "pinned" : "refused", "x-tempel-pinned-at": String(Date.now()) },
  });
}

// A pin is a record of a card scanned on this device; the hand itself does not survive a reload,
// so pins older than a week are dropped (checked whenever a new card is pinned). A week, not a day,
// so a long-lived tab never loses the pin of a card it still has bound.
const PIN_MAX_AGE_MS = 7 * 24 * 3600e3;
async function expireOldPins(cache) {
  for (const req of await cache.keys()) {
    if (req.url === REVOKED_KEY) continue;
    const res = await cache.match(req);
    const at = Number(res?.headers.get("x-tempel-pinned-at") || 0);
    if (Date.now() - at > PIN_MAX_AGE_MS) await cache.delete(req);
  }
}

function cardIdFromPath(pathname) {
  const m = /^\/(?:c|p)\/([0-9a-f]{16})\//.exec(pathname);
  return m ? m[1] : null;
}

// Pin / revoke / unpin run one at a time, in arrival order, so a revoke can never interleave with
// an in-flight pin (and a revoke sent after a pin always wins).
let queue = Promise.resolve();
self.addEventListener("message", (event) => {
  const msg = event.data || {};
  const port = event.ports?.[0];
  const reply = (body) => port?.postMessage(body);
  // Some engines leave event.origin empty for client messages; fall back to the client's URL.
  let from = event.origin || "";
  try { if (!from && event.source?.url) from = new URL(event.source.url).origin; } catch { from = ""; }
  if (from !== self.location.origin) { reply({ ok: false, error: `refused message from ${from || "an unknown origin"}` }); return; }
  const job = queue.then(() => (async () => {
    try {
      if (msg.type === "pin") {
        // msg: { cardId, networkUrl: "https://kartu-1.edycu.dev/c/<id>/lapak", files: { name: text } }
        const dir = new URL("./", msg.networkUrl);
        if (!MIRROR_HOSTS.has(dir.host)) throw new Error(`not a Tempel mirror host: ${dir.host}`);
        if (cardIdFromPath(dir.pathname) !== msg.cardId) throw new Error("network URL does not belong to this card");
        const cache = await caches.open(PIN_CACHE);
        await expireOldPins(cache);
        const ALLOWED = new Set(["agent-manifest.json", "lapak.network.json", "links.json"]);
        for (const name of Object.keys(msg.files)) if (!ALLOWED.has(name)) throw new Error(`refused pin file name: ${name}`);
        for (const [name, text] of Object.entries(msg.files)) {
          await cache.put(new URL(name, dir).href, json(text));
        }
        const revoked = await revokedSet();
        if (revoked.delete(msg.cardId)) await saveRevoked(revoked);
        reply({ ok: true, pinned: Object.keys(msg.files).map((n) => new URL(n, dir).href) });
      } else if (msg.type === "revoke" || msg.type === "unpin") {
        const cache = await caches.open(PIN_CACHE);
        for (const req of await cache.keys()) {
          if (cardIdFromPath(new URL(req.url).pathname) === msg.cardId) await cache.delete(req);
        }
        if (msg.type === "unpin") { reply({ ok: true }); return; }
        const revoked = await revokedSet();
        revoked.add(msg.cardId);
        await saveRevoked(revoked);
        reply({ ok: true });
      } else if (msg.type === "pins") {
        const cache = await caches.open(PIN_CACHE);
        reply({ ok: true, pins: (await cache.keys()).map((r) => r.url).filter((u) => u !== REVOKED_KEY), revoked: [...await revokedSet()] });
      }
    } catch (e) {
      reply({ ok: false, error: String(e.message || e) });
    }
  })());
  queue = job.catch(() => {});
  event.waitUntil(job);
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === "GET" && REVOCATION_PATH.test(url.pathname) && (url.host === "tempel.edycu.dev" || url.origin === self.location.origin)) {
    event.respondWith(revocationList(event.request));
    return;
  }
  if (url.origin === self.location.origin && event.request.method === "GET" && !url.pathname.startsWith("/api/")) {
    event.respondWith(shell(event.request, url));
    return;
  }
  if (!MIRROR_HOSTS.has(url.host)) return; // everything else: the browser's normal path
  event.respondWith((async () => {
    const cardId = cardIdFromPath(url.pathname);
    if (cardId && (await revokedSet()).has(cardId)) return json({ error: "card revoked" }, 410);
    if (cardId && url.pathname.endsWith("/bundle.tpb") && event.request.method === "GET") {
      return fetch(event.request); // untrusted bytes; the page accepts them only if they hash to the signed digest
    }
    const cache = await caches.open(PIN_CACHE);
    const hit = await cache.match(url.href, { ignoreSearch: true });
    if (hit) return hit;
    return json({ error: "not a pinned, verified card path (Tempel approves cards, not origins)" }, 403);
  })());
});

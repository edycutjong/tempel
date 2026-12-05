// Tetangga's Service Worker: the pin gate for ONE stall card on ONE mirror host.
//
// The sponsor runtime fetches a linked peer's agent-manifest.json / lapak.network.json /
// links.json from the peer's URL and has no hash check of its own. This page verifies the card
// with paper-peer, expands the VERIFIED bundle itself and pins those bytes here under the
// card's network URL. Then, for the mirror host:
//   - a pinned path          -> served from the pin (the mirror receives no request for it)
//   - /c/<id>/bundle.tpb     -> passes through (never trusted; this site never reads it)
//   - a revoked card's path  -> 410 Gone
//   - anything else          -> 403 (approval is per card, never per origin)
// Pins are written only by a message from this origin, acknowledged back. This worker does not
// cache this site's own files and gives no offline mode.
const PIN_CACHE = "tetangga-pins-v1";
const MIRROR_HOSTS = new Set(["kartu-1.edycu.dev"]);
const REVOKED_KEY = "https://tetangga.invalid/__revoked";
const ALLOWED_FILES = new Set(["agent-manifest.json", "lapak.network.json", "links.json"]);
const PIN_MAX_AGE_MS = 24 * 3600e3;

self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function json(body, status = 200) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*", "x-tetangga-pin": status === 200 ? "pinned" : "refused", "x-tetangga-pinned-at": String(Date.now()) },
  });
}

const cardIdFromPath = (pathname) => (/^\/c\/([0-9a-f]{16})\//.exec(pathname) || [])[1] || null;

async function revokedSet() {
  const res = await (await caches.open(PIN_CACHE)).match(REVOKED_KEY);
  return new Set(res ? await res.json() : []);
}
async function saveRevoked(set) {
  await (await caches.open(PIN_CACHE)).put(REVOKED_KEY, new Response(JSON.stringify([...set]), { headers: { "content-type": "application/json" } }));
}
async function expireOldPins(cache) {
  for (const req of await cache.keys()) {
    if (req.url === REVOKED_KEY) continue;
    const at = Number((await cache.match(req))?.headers.get("x-tetangga-pinned-at") || 0);
    if (Date.now() - at > PIN_MAX_AGE_MS) await cache.delete(req);
  }
}

// Pin / revoke / unpin run one at a time, in arrival order: a revoke sent after a pin always wins.
let queue = Promise.resolve();
self.addEventListener("message", (event) => {
  const msg = event.data || {};
  const port = event.ports?.[0];
  const reply = (body) => port?.postMessage(body);
  let from = event.origin || "";
  try { if (!from && event.source?.url) from = new URL(event.source.url).origin; } catch { from = ""; }
  if (from !== self.location.origin) { reply({ ok: false, error: `refused message from ${from || "an unknown origin"}` }); return; }
  const job = queue.then(() => (async () => {
    try {
      const cache = await caches.open(PIN_CACHE);
      if (msg.type === "pin") {
        const dir = new URL("./", msg.networkUrl);
        if (!MIRROR_HOSTS.has(dir.host)) throw new Error(`not a mirror host this site pins: ${dir.host}`);
        if (cardIdFromPath(dir.pathname) !== msg.cardId) throw new Error("network URL does not belong to this card");
        await expireOldPins(cache);
        for (const name of Object.keys(msg.files)) if (!ALLOWED_FILES.has(name)) throw new Error(`refused pin file name: ${name}`);
        for (const [name, text] of Object.entries(msg.files)) await cache.put(new URL(name, dir).href, json(text));
        const revoked = await revokedSet();
        if (revoked.delete(msg.cardId)) await saveRevoked(revoked);
        reply({ ok: true, pinned: Object.keys(msg.files).map((n) => new URL(n, dir).href) });
      } else if (msg.type === "revoke" || msg.type === "unpin") {
        for (const req of await cache.keys()) if (cardIdFromPath(new URL(req.url).pathname) === msg.cardId) await cache.delete(req);
        if (msg.type === "revoke") {
          const revoked = await revokedSet();
          revoked.add(msg.cardId);
          await saveRevoked(revoked);
        }
        reply({ ok: true });
      } else if (msg.type === "pins") {
        reply({ ok: true, pins: (await cache.keys()).map((r) => r.url).filter((u) => u !== REVOKED_KEY), revoked: [...await revokedSet()] });
      } else {
        reply({ ok: false, error: `unknown message ${String(msg.type).slice(0, 20)}` });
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
  if (!MIRROR_HOSTS.has(url.host)) return; // everything else, this site's own files included: the browser's normal path
  event.respondWith((async () => {
    const cardId = cardIdFromPath(url.pathname);
    if (cardId && (await revokedSet()).has(cardId)) return json({ error: "card revoked" }, 410);
    if (cardId && url.pathname.endsWith("/bundle.tpb") && event.request.method === "GET") return fetch(event.request);
    const hit = await (await caches.open(PIN_CACHE)).match(url.href, { ignoreSearch: true });
    return hit || json({ error: "not a pinned, verified card path (this site approves cards, not origins)" }, 403);
  })());
});

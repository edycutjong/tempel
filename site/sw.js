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
const MIRROR_HOSTS = new Set(["kartu.edycu.dev", "kartu-1.edycu.dev", "kartu-2.edycu.dev", "kartu-3.edycu.dev"]);
const REVOKED_KEY = "https://tempel.invalid/__revoked";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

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
    headers: { "content-type": "application/json", "access-control-allow-origin": "*", "x-tempel-pin": status === 200 ? "pinned" : "refused" },
  });
}

function cardIdFromPath(pathname) {
  const m = /^\/(?:c|p)\/([0-9a-f]{16})\//.exec(pathname);
  return m ? m[1] : null;
}

self.addEventListener("message", (event) => {
  const msg = event.data || {};
  const port = event.ports?.[0];
  if (!event.origin || event.origin !== self.location.origin) return;
  const reply = (body) => port?.postMessage(body);
  event.waitUntil((async () => {
    try {
      if (msg.type === "pin") {
        // msg: { cardId, networkUrl: "https://kartu-1.edycu.dev/c/<id>/lapak", files: { name: text } }
        const dir = new URL("./", msg.networkUrl);
        if (!MIRROR_HOSTS.has(dir.host)) throw new Error(`not a Tempel mirror host: ${dir.host}`);
        if (cardIdFromPath(dir.pathname) !== msg.cardId) throw new Error("network URL does not belong to this card");
        const cache = await caches.open(PIN_CACHE);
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
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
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

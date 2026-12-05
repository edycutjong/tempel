// What Tempel wires into the UNMODIFIED sponsor runtime (agentify-website/nsdeploy):
//  1. engine.onLinkRequired → the card-slot resolver: lapak_n binds only to the card in slot n,
//     and only after that card verified; its files are expanded by Tempel and pinned in the SW.
//  2. engine.onConsent wrapper: never "always" (the runtime would remember a whole host),
//     denies a slot whose card is no longer verified.
//  3. Purge of the runtime's persisted link bindings (nsdeploy-link-v1::…), which would
//     otherwise rebind a slot without calling onLinkRequired.
//  4. Targeted drop on revoke: unbind the slot, forget the compiled peer, SW answers 410.
import { expandBundle, virtualNetworkUrl, mirrorNetworkUrl, mirrorBaseFor } from "../vendor/paper-peer/index.js";

const LINK_PREFIX = "nsdeploy-link-v1::";
export const slotOfReference = (ref) => { const m = /^lapak_([123])$/.exec(String(ref)); return m ? Number(m[1]) : null; };

/** Ask the SW to do something; resolves with its reply (the pin ack gate). */
export async function swCall(message, timeoutMs = 5000) {
  const reg = await navigator.serviceWorker.ready;
  const target = navigator.serviceWorker.controller || reg.active;
  if (!target) throw new Error("Service Worker not active");
  return new Promise((resolve, reject) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => reject(new Error("Service Worker did not answer")), timeoutMs);
    ch.port1.onmessage = (e) => { clearTimeout(t); e.data?.ok ? resolve(e.data) : reject(new Error(e.data?.error || "Service Worker refused")); };
    target.postMessage(message, [ch.port2]);
  });
}

// Trusted Types: serviceWorker.register() takes a TrustedScriptURL. Tempel's one policy allows
// exactly one script URL, its own Service Worker. (The runtime keeps its own policy.)
let ttPolicy = null;
function swScriptUrl(url) {
  if (!globalThis.trustedTypes) return url;
  ttPolicy ||= globalThis.trustedTypes.createPolicy("tempel", {
    createScriptURL: (u) => { if (u !== "/sw.js") throw new TypeError(`tempel policy: refused script URL ${u}`); return u; },
  });
  return ttPolicy.createScriptURL(url);
}

export async function ensureServiceWorker(url = "/sw.js") {
  if (!("serviceWorker" in navigator)) throw new Error("This browser has no Service Worker: Tempel cannot pin verified cards");
  await navigator.serviceWorker.register(swScriptUrl(url), { scope: "/" });
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    // A hard reload bypasses the SW for this page load; clients.claim() normally takes it back.
    await Promise.race([
      new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true })),
      new Promise((resolve) => setTimeout(resolve, 8000)),
    ]);
  }
  return Boolean(navigator.serviceWorker.controller);
}

/** The network URL a verified card is pinned under: issuer mirror path, else the slot's virtual path. */
export function networkUrlFor(verdict, slot, issuers) {
  const iss = issuers.find((i) => i.name === verdict.issuer?.name && i.class === verdict.issuer?.class);
  const base = mirrorBaseFor(verdict.pointer, iss);
  return base ? mirrorNetworkUrl(base, verdict.card_id) : virtualNetworkUrl(slot, verdict.card_id);
}

export async function pinCard(verdict, slot, issuers) {
  const networkUrl = networkUrlFor(verdict, slot, issuers);
  const { files } = expandBundle(verdict.bundle, verdict.capsBits, { iat: verdict.iat });
  const ack = await swCall({ type: "pin", cardId: verdict.card_id, networkUrl, files });
  return { networkUrl, ack };
}

export function purgeStoredLinks(slot = null) {
  const doomed = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k?.startsWith(LINK_PREFIX)) continue;
    if (slot === null ? /::lapak_[123]$/.test(k) : k.endsWith(`::lapak_${slot}`)) doomed.push(k);
  }
  for (const k of doomed) localStorage.removeItem(k);
  return doomed.length;
}

/**
 * @param {object} engine sponsor Engine (after boot)
 * @param {import("./market.js").Market} market
 * @param {object} [hooks] { onLink(slot, networkUrl), log(event) }
 */
export function wireEngine(engine, market, hooks = {}) {
  const log = hooks.log || (() => {});
  const bound = new Map(); // slot → { cardId, networkUrl }

  engine.onLinkRequired = async ({ reference }) => {
    const slot = slotOfReference(reference);
    log({ type: "link_required", reference, slot });
    if (!slot) return null;
    // Without a controlling SW the runtime's peer fetches would bypass the pin and read the mirror's
    // bytes unchecked — so no link at all (fail closed).
    if (!navigator.serviceWorker?.controller) { log({ type: "link_refused", slot, reason: "no controlling Service Worker" }); return null; }
    // Re-run the whole gate now (revocation may have landed since the scan).
    await market.refresh();
    const entry = market.slots.get(slot);
    if (!entry || entry.verdict.state !== "verified") { log({ type: "link_refused", slot, reason: entry?.verdict.state ?? "empty" }); return null; } // null = "not linked"
    const { networkUrl } = await pinCard(entry.verdict, slot, market.issuers);
    bound.set(slot, { cardId: entry.verdict.card_id, networkUrl });
    hooks.onLink?.(slot, networkUrl);
    return networkUrl;
  };

  const defaultConsent = engine.onConsent;
  engine.onConsent = async (info) => {
    // A peer call for a slot whose card is no longer verified is denied without asking.
    for (const [slot, b] of bound) {
      if (info.peerOrigin && b.networkUrl.includes(info.peerOrigin)) {
        const e = market.slots.get(slot);
        if (!e || e.verdict.state !== "verified" || e.verdict.card_id !== b.cardId) { log({ type: "consent_denied", slot }); return "decline"; }
      }
    }
    const answer = typeof defaultConsent === "function" ? await defaultConsent(info) : "decline";
    return answer === "always" ? "allow" : answer; // never remember a whole host
  };

  /** Unbind a slot everywhere the runtime keeps it (targeted drop). */
  async function dropSlot(slot, { revokedCardId = null, remember410 = true } = {}) {
    const b = bound.get(slot);
    const net = engine.top?.network;
    try { net?.setLink?.(`lapak_${slot}`, null); } catch (e) { log({ type: "setLink_failed", error: String(e) }); }
    if (b) {
      const dir = new URL("./", b.networkUrl).href.replace(/\/$/, "");
      for (const key of [...(engine.registry?.cache?.keys?.() || [])]) {
        if (key.startsWith(dir) || key.includes(b.cardId)) engine.registry.cache.delete(key);
      }
    }
    purgeStoredLinks(slot);
    bound.delete(slot);
    if (revokedCardId) await swCall({ type: remember410 ? "revoke" : "unpin", cardId: revokedCardId });
  }

  // Whenever a bound slot's card stops being verified (revoked, expired, removed), drop it from
  // the runtime at once — before the model can call it again.
  market.onChange(async () => {
    for (const [slot, b] of [...bound]) {
      const e = market.slots.get(slot);
      if (!e || e.verdict.state !== "verified" || e.verdict.card_id !== b.cardId) {
        // Any drop (revoked, expired, removed) purges the pin; only a revocation is remembered as 410.
        await dropSlot(slot, { revokedCardId: b.cardId, remember410: e?.verdict.state === "revoked" });
        log({ type: "slot_dropped", slot, cardId: b.cardId, state: e?.verdict.state ?? "removed" });
      }
    }
  });

  purgeStoredLinks();
  return { bound, dropSlot };
}

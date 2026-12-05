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
// Hosts the Service Worker pins under (same list as sw.js MIRROR_HOSTS).
export const MIRROR_HOSTS = new Set(["kartu.edycu.dev", "kartu-1.edycu.dev", "kartu-2.edycu.dev", "kartu-3.edycu.dev"]);
export const slotOfReference = (ref) => { const m = /^lapak_([123])$/.exec(String(ref)); return m ? Number(m[1]) : null; };

/** Ask the SW to do something; resolves with its reply (the pin ack gate). */
export async function swCall(message, timeoutMs = 5000) {
  const reg = await navigator.serviceWorker.ready;
  const target = navigator.serviceWorker.controller || reg.active;
  if (!target) throw new Error("Service Worker not active");
  return new Promise((resolve, reject) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => { ch.port1.close(); reject(new Error("Service Worker did not answer")); }, timeoutMs);
    // One answer per channel: close the port so no channel outlives its call.
    ch.port1.onmessage = (e) => { clearTimeout(t); ch.port1.close(); e.data?.ok ? resolve(e.data) : reject(new Error(e.data?.error || "Service Worker refused")); };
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
  const iss = issuers.find((i) => i.kid === verdict.issuer?.kid && i.name === verdict.issuer?.name && i.class === verdict.issuer?.class);
  const base = mirrorBaseFor(verdict.pointer, iss);
  let host = null;
  try { host = base ? new URL(base).host : null; } catch { host = null; }
  // The bytes are pinned locally either way, so a card whose signed URL names another host (the
  // spec's explicit-URL form) is pinned under the slot's virtual path instead of being refused.
  return host && MIRROR_HOSTS.has(host) ? mirrorNetworkUrl(base, verdict.card_id) : virtualNetworkUrl(slot, verdict.card_id);
}

const WORD = { revoked: "DICABUT (revoked)", expired: "KEDALUWARSA (expired)", forged: "PALSU (tampered)", unknown_issuer: "TIDAK DIKENAL (unknown issuer)", not_yet_valid: "not yet valid", pointer_valid_bundle_unverified: "not verified (contents not checked — no bytes)" };

/** The reason a slot cannot be linked, in words the model can repeat to the buyer. */
export function refusalText(slot, entry) {
  if (!entry) return `Slot ${slot} holds no card. Ask the buyer to scan one; do not invent a stall.`;
  const v = entry.verdict;
  const who = v.bundle?.n || (v.card_id ? `card ${v.card_id}` : `the card in slot ${slot}`);
  const why = v.revocation?.entry?.reason || v.checks?.find((c) => !c.ok)?.detail || v.reason || "";
  const by = v.issuer?.name ? ` by ${v.issuer.name}` : "";
  return `Refused by Tempel: ${who} (slot ${slot}) is ${WORD[v.state] || v.state}${v.state === "revoked" ? by : ""}${why ? `: "${why}"` : ""}. Do not use this stall; re-plan with the verified cards only and tell the buyer why.`;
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
  const visitAllowed = new Set(); // card ids the buyer allowed "for this visit" (never a host)

  engine.onLinkRequired = async ({ reference }) => {
    const slot = slotOfReference(reference);
    log({ type: "link_required", reference, slot });
    if (!slot) return null;
    // Without a controlling SW the runtime's peer fetches would bypass the pin and read the mirror's
    // bytes unchecked — so no link at all (fail closed).
    if (!navigator.serviceWorker?.controller) {
      log({ type: "link_refused", slot, reason: "no controlling Service Worker" });
      throw new Error("Tempel cannot pin this card's agent in this browser (no Service Worker), so it is not contacted. Answer from website_card_offer only.");
    }
    // Re-run the whole gate now (revocation may have landed since the scan).
    await market.refresh();
    const entry = market.slots.get(slot);
    if (!entry || entry.verdict.state !== "verified") {
      const reason = refusalText(slot, entry);
      log({ type: "link_refused", slot, reason: entry?.verdict.state ?? "empty", text: reason });
      // A thrown error reaches the model as "Error from tool 'lapak_n': <reason>" (runtime/runner.js),
      // instead of the runtime's misleading "The user did not link …" for a null answer.
      throw new Error(reason);
    }
    const { networkUrl } = await pinCard(entry.verdict, slot, market.trustedIssuers());
    // The pin awaited: if the slot changed meanwhile (revoked, removed, replaced), undo it — the
    // SW handles messages in order, so this revoke lands after the pin — and do not link.
    const after = market.slots.get(slot);
    if (!after || after.verdict.state !== "verified" || after.verdict.card_id !== entry.verdict.card_id) {
      await swCall({ type: after?.verdict.state === "revoked" ? "revoke" : "unpin", cardId: entry.verdict.card_id }).catch(() => {});
      throw new Error(refusalText(slot, after));
    }
    bound.set(slot, { cardId: entry.verdict.card_id, networkUrl });
    hooks.onLink?.(slot, networkUrl);
    return networkUrl;
  };

  const hostOf = (u) => { try { return new URL(u).host; } catch { return null; } };
  const defaultConsent = engine.onConsent;
  engine.onConsent = async (info) => {
    // Consent is per CARD, not per host: the runtime labels a link peer with its reference
    // (lapak_n), so the slot — and the exact card bound to it — is known even when several cards
    // share one mirror host.
    const slot = slotOfReference(info.peerLabel);
    if (slot) {
      const b = bound.get(slot);
      if (!b) { log({ type: "consent_denied", slot }); return "decline"; }
      // The runtime calls onLinkRequired only for the FIRST call of a slot; every later call comes
      // through here. Re-run the whole gate now, so an issuer's revocation stops the very next call.
      try { await market.refresh(); } catch (err) { log({ type: "refresh_failed", slot, error: String(err) }); }
      const e = market.slots.get(slot);
      if (!e || e.verdict.card_id !== b.cardId) { log({ type: "consent_denied", slot }); return "decline"; }
      if (e.verdict.state !== "verified") {
        const reason = refusalText(slot, e);
        log({ type: "consent_denied", slot, state: e.verdict.state, text: reason });
        // Thrown, it reaches the model as "Error from tool 'lapak_n': <reason>" (runtime/runner.js).
        throw new Error(reason);
      }
      const v = e.verdict;
      if (visitAllowed.has(v.card_id)) { log({ type: "consent", slot, answer: "allow (this card, this visit)" }); return "allow"; }
      info = { ...info, card: { slot, seller: v.bundle?.n, issuer: v.issuer?.name, issuerClass: v.issuer?.class, card_id: v.card_id, kid: v.kid, prices_as_printed: v.iat } };
    } else {
      // Any other peer on a host that serves a bound card is not a card the buyer approved: refuse
      // without asking (the Service Worker also answers 403 for every unpinned path there, A11).
      for (const [s2, b] of bound) {
        if (info.peerOrigin && hostOf(b.networkUrl) === String(info.peerOrigin).replace(/^https?:\/\//, "")) { log({ type: "consent_denied", slot: s2, peer: info.peerLabel }); return "decline"; }
      }
    }
    const answer = typeof defaultConsent === "function" ? await defaultConsent(info) : "decline";
    log({ type: "consent", slot, answer });
    if (slot && answer !== "decline") {
      // The dialog awaited the buyer: the card may have been revoked or removed meanwhile.
      const b2 = bound.get(slot);
      const e2 = market.slots.get(slot);
      if (!b2 || !e2 || e2.verdict.state !== "verified" || e2.verdict.card_id !== b2.cardId) { log({ type: "consent_denied", slot, after: "dialog" }); return "decline"; }
      if (answer === "card-visit") { visitAllowed.add(b2.cardId); return "allow"; }
    }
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
    if (b) visitAllowed.delete(b.cardId);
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

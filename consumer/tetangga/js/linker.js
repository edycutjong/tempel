// What this site wires into the UNMODIFIED sponsor runtime so that the stall card pinned to the
// board can become an agent, and only from bytes that verified:
//   1. engine.onLinkRequired: the one link slot (warung_c1) is bound only after the card verified
//      HERE (paper-peer: signature, digest, expiry, revocation) and the Service Worker acknowledged
//      a pin of the files this page expanded from the verified bundle itself.
//   2. engine.onConsent: the card is re-verified before EVERY call of that slot (the runtime asks
//      onLinkRequired only for the first call); a card that stopped verifying is dropped and refused.
//      "Always allow" is never passed on for the slot: it would remember a whole host, not a card.
//   3. Persisted link bindings (nsdeploy-link-v1::...) are purged at start, because the runtime would
//      rebind the slot from them without asking onLinkRequired.
// With no controlling Service Worker nothing is linked (fail closed): the runtime's own fetches
// would then read the mirror's bytes unchecked.
import { expandBundle, mirrorNetworkUrl } from "../vendor/paper-peer/index.js";

export const SLOT = "warung_c1";
export const MIRROR_HOST = "kartu-1.edycu.dev";
const LINK_PREFIX = "nsdeploy-link-v1::";

/** The reason a slot cannot be linked, in words the model can repeat. */
export function refusalText(result) {
  if (!result) return "The board has no card to link. Do not invent a stall.";
  const why = result.revocation?.reason || result.checks?.find((c) => !c.ok)?.detail || result.reason || "";
  return `Refused by this page: the card pinned to the board is not verified (${result.state}${why ? `: ${why}` : ""}). Do not quote its stall; tell the visitor why.`;
}

export function networkUrlFor(verified) {
  if (!verified?.mirrorBase) throw new Error("the card names no mirror");
  const host = new URL(verified.mirrorBase).host;
  if (host !== MIRROR_HOST) throw new Error(`this page pins cards only from ${MIRROR_HOST}, not ${host}`);
  return mirrorNetworkUrl(verified.mirrorBase, verified.cardId);
}

export function purgeStoredLinks(storage = globalThis.localStorage) {
  const doomed = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k?.startsWith(LINK_PREFIX) && k.endsWith(`::${SLOT}`)) doomed.push(k);
  }
  for (const k of doomed) storage.removeItem(k);
  return doomed.length;
}

/**
 * @param {object} engine sponsor Engine (after boot)
 * @param {object} deps
 * @param {()=>Promise<object>} deps.check re-verifies the board's card (CardChecker.check result)
 * @param {{active:()=>boolean, pin:Function, release:Function}} deps.sw Service Worker adapter
 * @param {Storage} [deps.storage]
 * @param {(event:object)=>void} [deps.log]
 */
export function wireLinker(engine, { check, sw, storage = globalThis.localStorage, log = () => {}, onChange = () => {} }) {
  const state = { bound: null }; // { cardId, networkUrl }
  const defaultConsent = engine.onConsent;

  async function drop({ revoked }) {
    const b = state.bound;
    try { engine.top?.network?.setLink?.(SLOT, null); } catch (e) { log({ type: "setLink_failed", error: String(e) }); }
    if (b) {
      const dir = new URL("./", b.networkUrl).href.replace(/\/$/, "");
      for (const key of [...(engine.registry?.cache?.keys?.() || [])]) if (key.startsWith(dir) || key.includes(b.cardId)) engine.registry.cache.delete(key);
    }
    try { purgeStoredLinks(storage); } catch { /* storage blocked */ }
    state.bound = null;
    if (b) { try { await sw.release(b.cardId, { revoked }); } catch (e) { log({ type: "release_failed", error: String(e) }); } }
    onChange({ linked: false });
  }

  engine.onLinkRequired = async ({ reference }) => {
    if (reference !== SLOT) return null;
    log({ type: "link_required", reference });
    if (!sw.active()) {
      log({ type: "link_refused", reason: "no controlling Service Worker" });
      throw new Error("This page cannot pin the card's agent in this browser (no Service Worker), so it is not contacted. Do not guess its menu.");
    }
    const r = await check();
    if (r.state !== "verified" || !r.verified) {
      log({ type: "link_refused", reason: r.state });
      throw new Error(refusalText(r));
    }
    const v = { ...r.verified, cardId: r.card_id };
    const networkUrl = networkUrlFor(v);
    const { files } = expandBundle(v.bundle, v.capsBits, { iat: v.iat });
    await sw.pin(r.card_id, networkUrl, files);
    state.bound = { cardId: r.card_id, networkUrl };
    onChange({ linked: true, networkUrl, cardId: r.card_id });
    log({ type: "linked", networkUrl, cardId: r.card_id });
    return networkUrl;
  };

  engine.onConsent = async (info) => {
    const isSlot = info.peerLabel === SLOT || (state.bound && info.peerOrigin === MIRROR_HOST);
    if (!isSlot) return typeof defaultConsent === "function" ? defaultConsent(info) : "decline";
    if (!state.bound) { log({ type: "consent_denied", reason: "slot not bound" }); return "decline"; }
    let r;
    try { r = await check(); } catch (e) { log({ type: "recheck_failed", error: String(e) }); await drop({ revoked: false }); throw new Error("Could not re-check the card just now, so its agent is not contacted."); }
    if (r.state !== "verified" || r.card_id !== state.bound.cardId) {
      await drop({ revoked: r.state === "revoked" });
      log({ type: "consent_denied", state: r.state });
      throw new Error(refusalText(r));
    }
    const answer = typeof defaultConsent === "function" ? await defaultConsent({ ...info, peerLabel: `${r.seller} (card ${r.card_id}, verified on this page)`, card: { seller: r.seller, issuer: r.issuer, card_id: r.card_id } }) : "decline";
    log({ type: "consent", answer });
    if (answer !== "decline") {
      // The dialog waited for the visitor: the card may have been revoked meanwhile.
      let r2 = null;
      try { r2 = await check(); } catch { r2 = null; }
      if (!r2 || r2.state !== "verified" || r2.card_id !== state.bound?.cardId) {
        await drop({ revoked: r2?.state === "revoked" });
        log({ type: "consent_denied", after: "dialog" });
        return "decline";
      }
    }
    return answer === "always" ? "allow" : answer; // never remember a whole host
  };

  try { purgeStoredLinks(storage); } catch { /* storage blocked */ }
  return { state, drop };
}

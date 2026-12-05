// verifyCard: the whole gate in one function, used by Tempel's scanner, the bridge's
// verify_card, the CLI and the second-origin consumer.
//
// Trust: pinned issuers first, then locally trusted ones. A card is trusted only when its
// signature verifies against an entry's SPKI bytes — a 4-byte kid match alone never selects
// a key (A16). States (stamp words in brackets):
//   verified [SESUAI]  · unknown_issuer [TIDAK DIKENAL] · forged [PALSU] · expired [KEDALUWARSA]
//   not_yet_valid · revoked [DICABUT] · pointer_valid_bundle_unverified (no bundle bytes, A14)
import { hex } from "./codecs.js";
import { CARD_DOMAIN, MAX_VALIDITY_SECONDS, capsToList, parsePointer } from "./card.js";
import { bundleDigest, decodeBundle } from "./bundle.js";
import { importSpki, kidOf, verifyDomain } from "./crypto.js";
import { findRevocation } from "./revocation.js";
import { bytesEqual } from "./codecs.js";

export const CLOCK_SKEW_SECONDS = 600;

/**
 * @param {Uint8Array} pointerBytes
 * @param {object} opts
 * @param {Array<{kid:string,name:string,spki:Uint8Array,class:"pinned"|"local"|"imported",mirrors?:string[]}>} opts.issuers
 * @param {Uint8Array} [opts.bundleBytes]
 * @param {(kidHex:string, issuer:object)=>Promise<{status:"fresh"|"stale"|"unknown", list?:object, source:string, asOf?:string}>} [opts.revocationFor]
 * @param {number} [opts.now] unix seconds
 */
export async function verifyCard(pointerBytes, { issuers = [], bundleBytes = null, revocationFor = null, now = Math.floor(Date.now() / 1000) } = {}) {
  const checks = [];
  const result = (state, extra = {}) => ({ state, checks, ...extra });

  let p;
  try {
    p = parsePointer(pointerBytes);
    checks.push({ id: "format", ok: true });
  } catch (e) {
    checks.push({ id: "format", ok: false, detail: e.message });
    return result("forged", { reason: e.message });
  }
  const kidHex = hex(p.kid);
  const cardId = hex(p.cardId);
  const base = { kid: kidHex, card_id: cardId, caps: capsToList(p.caps), capsBits: p.caps, iat: p.iat, exp: p.exp, mirrorIndex: p.mirrorIndex, url: p.url, pointer: p };

  // Signature against every candidate key. Order: pinned, then local/imported. Only the SPKI
  // bytes decide; the kid narrows the search and is re-derived from the SPKI, never trusted.
  const ordered = [...issuers.filter((i) => i.class === "pinned"), ...issuers.filter((i) => i.class !== "pinned")];
  let issuer = null;
  let kidMatched = false;
  for (const cand of ordered) {
    const candKid = hex(await kidOf(cand.spki));
    if (candKid !== kidHex) continue;
    kidMatched = true;
    const key = await importSpki(cand.spki);
    if (await verifyDomain(key, CARD_DOMAIN, p.body, p.sig)) { issuer = cand; break; }
  }
  if (!issuer) {
    checks.push({ id: "signature", ok: false, detail: kidMatched ? "signature does not match the issuer's key" : "issuer not in the trust list" });
    return result(kidMatched ? "forged" : "unknown_issuer", base);
  }
  checks.push({ id: "signature", ok: true, detail: `${issuer.name} (${issuer.class})` });
  const withIssuer = { ...base, issuer: { kid: kidHex, name: issuer.name, class: issuer.class } };

  if (p.exp - p.iat > MAX_VALIDITY_SECONDS) {
    checks.push({ id: "validity", ok: false, detail: "validity over 400 days" });
    return result("forged", withIssuer);
  }
  if (p.iat > now + CLOCK_SKEW_SECONDS) {
    checks.push({ id: "validity", ok: false, detail: "issued in the future" });
    return result("not_yet_valid", withIssuer);
  }
  if (now > p.exp) {
    checks.push({ id: "validity", ok: false, detail: `expired ${new Date(p.exp * 1000).toISOString()}` });
    return result("expired", withIssuer);
  }
  checks.push({ id: "validity", ok: true });

  // Revocation (issuer-class source). Unknown/stale never blocks reading, always blocks ordering.
  let revocation = { status: "unknown", source: "none" };
  if (revocationFor) {
    try { revocation = await revocationFor(kidHex, issuer); } catch (e) { revocation = { status: "unknown", source: "error", detail: e.message }; }
  }
  const hit = revocation.list ? findRevocation(revocation.list, cardId) : null;
  if (hit) {
    checks.push({ id: "revocation", ok: false, detail: hit.reason, source: revocation.source });
    return result("revoked", { ...withIssuer, revocation: { ...revocation, entry: hit } });
  }
  checks.push({ id: "revocation", ok: revocation.status === "fresh", detail: revocation.status, source: revocation.source, asOf: revocation.asOf });

  // Bundle bytes: no bytes ⇒ never "verified" (A14).
  if (!bundleBytes) {
    checks.push({ id: "digest", ok: false, detail: "no bytes" });
    return result("pointer_valid_bundle_unverified", { ...withIssuer, revocation, orderable: false });
  }
  const d = await bundleDigest(bundleBytes);
  if (!bytesEqual(d, p.digest)) {
    checks.push({ id: "digest", ok: false, detail: "bundle bytes do not match the signed digest" });
    return result("forged", withIssuer); // A3
  }
  let bundle;
  try {
    bundle = await decodeBundle(bundleBytes);
  } catch (e) {
    // Signed digest matched but the issuer signed an invalid bundle: refuse, never run it.
    checks.push({ id: "digest", ok: false, detail: `signed bundle invalid: ${e.message}` });
    return result("forged", withIssuer);
  }
  checks.push({ id: "digest", ok: true });
  const orderable = revocation.status === "fresh" && Boolean(p.caps & 4);
  return result("verified", { ...withIssuer, revocation, bundle, bundleBytes, orderable });
}

// This site's own use of the paper-peer library: check a printed Tempel card in the visitor's
// browser. It imports nothing from Tempel's page code. What it takes from Tempel is DATA, over
// HTTPS: the issuer list (/trust/issuers.json) and the issuer's signed revocation list
// (/api/trust/revocations/<kid>). The library decides:
//   - the signature is checked against the listed issuer's key bytes (a kid match alone never selects a key),
//   - the revocation list counts only if its own signature verifies and its seq is not below the
//     highest seq this browser has seen or the list's min_seq floor,
//   - "verified" needs bundle bytes whose SHA-256 equals the digest the issuer signed.
// What the page does NOT do: pin its own copy of the issuer list. Trust in the list is trust in
// HTTPS to tempel.edycu.dev (the page shows the key's fingerprint so a reader can compare it).
import {
  acceptRevocationList, bundleFromText, bytesEqual, fromB64, hex, mirrorBaseFor, pointerFromText, sha256, verifyCard,
} from "../vendor/paper-peer/index.js";

export const TEMPEL_ORIGIN = "https://tempel.edycu.dev";
export const TRUST_URL = `${TEMPEL_ORIGIN}/trust/issuers.json`;
const FETCH_TIMEOUT_MS = 4000;

/** Words the page shows for each state the library can return. */
export const STATE_WORDS = Object.freeze({
  verified: "VERIFIED",
  pointer_valid_bundle_unverified: "NOT VERIFIED: signed pointer only, no bundle bytes",
  forged: "FORGED: does not match what the issuer signed",
  unknown_issuer: "UNKNOWN ISSUER",
  expired: "EXPIRED",
  not_yet_valid: "NOT YET VALID",
  revoked: "REVOKED by its issuer",
  not_a_card: "NOT A TEMPEL CARD",
});

/** Trust list → the issuer entries verifyCard takes. "pinned" is the library's class for the list's own entries. */
export function issuersFromTrustList(trust) {
  return (trust?.issuers || []).map((i) => ({
    kid: i.kid, name: i.name, class: "pinned", spki: fromB64(i.spki_b64), mirrors: i.mirrors || [],
    revocation_url: i.revocation_url, min_seq: i.min_seq ?? 0, scope_note: i.scope_note,
  }));
}

/** localStorage-backed "highest revocation seq seen per kid" (anti-rollback across reloads). */
export function seqStore(storage = undefined, key = "tetangga-revocation-seq-v1") {
  const store = () => { try { return storage === undefined ? globalThis.localStorage : storage; } catch { return null; } };
  const read = () => { try { return JSON.parse(store()?.getItem(key) || "{}"); } catch { return {}; } };
  return {
    load: read,
    save(o) {
      try {
        const merged = read();
        for (const [k, v] of Object.entries(o)) if (!(k in merged) || v > merged[k]) merged[k] = v;
        store()?.setItem(key, JSON.stringify(merged));
      } catch { /* storage blocked: min_seq and this tab's memory still apply */ }
    },
  };
}

const timeout = () => (typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined);

export class CardChecker {
  /**
   * @param {object} [deps]
   * @param {typeof fetch} [deps.fetchImpl]
   * @param {()=>number} [deps.now] unix seconds
   * @param {{load:()=>object, save:(o:object)=>void}} [deps.seqs]
   * @param {string} [deps.trustUrl]
   */
  constructor({ fetchImpl = (...a) => globalThis.fetch(...a), now = () => Math.floor(Date.now() / 1000), seqs = seqStore(), trustUrl = TRUST_URL } = {}) {
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.trustUrl = trustUrl;
    this.highest = new Map(Object.entries(seqs?.load?.() || {}));
    this.seqs = seqs;
  }

  /** The issuer list as Tempel publishes it. Throws when it cannot be read: no list, no verdict. */
  async loadTrust() {
    const res = await this.fetchImpl(this.trustUrl, { cache: "no-cache", credentials: "omit", signal: timeout() });
    if (!res.ok) throw new Error(`issuer list answered ${res.status}`);
    const trust = await res.json();
    const issuers = issuersFromTrustList(trust);
    if (!issuers.length) throw new Error("issuer list holds no issuers");
    return { trust, issuers, fetchedAt: new Date(this.now() * 1000).toISOString() };
  }

  /** Revocation for one pinned issuer: fetch, verify the list's signature, refuse a rollback. */
  async revocationFor(kidHex, issuer) {
    if (!issuer.revocation_url) return { status: "unknown", source: "no revocation_url" };
    let raw = null;
    try {
      const res = await this.fetchImpl(issuer.revocation_url, { cache: "no-store", credentials: "omit", signal: timeout() });
      raw = res.ok ? await res.json() : null;
      if (!res.ok) return { status: "unknown", source: `unreachable (HTTP ${res.status})` };
    } catch (e) {
      return { status: "unknown", source: `unreachable (${String(e?.name || e).slice(0, 40)})` };
    }
    const r = await acceptRevocationList(raw, {
      spki: issuer.spki, kidHex, highestSeq: this.highest.get(kidHex) ?? -1, minSeq: issuer.min_seq ?? 0, now: this.now() * 1000,
    });
    if (!r.ok) return { status: "unknown", source: "rejected", detail: r.reason };
    this.highest.set(kidHex, r.list.seq);
    try { this.seqs?.save?.(Object.fromEntries(this.highest)); } catch { /* see seqStore */ }
    return { status: r.status, list: r.list, source: "online (signature verified)", asOf: r.list.issued_at, seq: r.list.seq };
  }

  /**
   * Check one printed card. `card` = { kunci, isi } text as printed (isi = the B1:... text, or null).
   * `withBundle: false` checks the kunci alone, as a scan that could not read the second QR would.
   * Never throws for a bad card: the state says why. Throws only when the issuer list is unreadable.
   */
  async check(card, { withBundle = true } = {}) {
    let parsed;
    try { parsed = pointerFromText(card.kunci); } catch (e) { return { state: "not_a_card", reason: e.message, checks: [] }; }
    const { trust, issuers, fetchedAt } = await this.loadTrust();
    let bundleBytes = null;
    let isiError = null;
    if (withBundle && card.isi) {
      try { bundleBytes = bundleFromText(card.isi); } catch (e) { isiError = `printed bundle unreadable: ${e.message}`; }
    }
    const v = await verifyCard(parsed.bytes, { issuers, bundleBytes, now: this.now(), revocationFor: (kid, iss) => this.revocationFor(kid, iss) });
    const issuer = issuers.find((i) => i.kid === v.kid && i.name === v.issuer?.name);
    const out = {
      state: v.state,
      checks: v.checks.map(({ id, ok, detail }) => ({ id, ok, detail: detail ?? null })),
      card_id: v.card_id ?? null,
      kid: v.kid ?? null,
      issuer: v.issuer?.name ?? null,
      expires: v.exp ? new Date(v.exp * 1000).toISOString().slice(0, 10) : null,
      seller: v.state === "verified" ? v.bundle.n : null,
      revocation: v.revocation ? {
        status: v.revocation.status, source: v.revocation.source ?? null, as_of: v.revocation.asOf ?? null,
        seq: v.revocation.seq ?? null, reason: v.revocation.entry?.reason ?? null, detail: v.revocation.detail ?? null,
      } : null,
      issuer_key_fingerprint: issuer ? hex(await sha256(issuer.spki)).slice(0, 16) : null,
      trust: { url: this.trustUrl, issuers: trust.issuers.length, fetched_at: fetchedAt },
      reason: v.reason ?? isiError ?? null,
    };
    if (v.pointer && bundleBytes) {
      const computed = await sha256(bundleBytes);
      out.digest = { signed: hex(v.pointer.digest), computed: hex(computed), equal: bytesEqual(computed, v.pointer.digest) };
    } else if (v.pointer) {
      out.digest = { signed: hex(v.pointer.digest), computed: null, equal: null };
    }
    if (isiError && v.state === "pointer_valid_bundle_unverified") out.checks.push({ id: "isi", ok: false, detail: isiError });
    // Held back from the JSON summary on purpose: the linker needs the verified object, nothing else does.
    Object.defineProperty(out, "verified", { enumerable: false, value: v.state === "verified" ? { bundle: v.bundle, capsBits: v.capsBits, iat: v.iat, pointer: v.pointer, issuer: v.issuer, mirrorBase: mirrorBaseFor(v.pointer, issuer) } : null });
    return out;
  }
}

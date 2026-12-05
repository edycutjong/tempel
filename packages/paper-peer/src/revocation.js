// Signed revocation lists. The transport (Edge Config, a file, a cache) is untrusted: a list
// counts only if its signature verifies against the issuer's SPKI AND its seq is not below
// max(highest seq seen for this kid, the trust list's min_seq floor) — anti-rollback (A6, A15).
import { b64url, fromB64url, hex, utf8 } from "./codecs.js";
import { canonicalJson } from "./bundle.js";
import { importSpki, signDomain, verifyDomain } from "./crypto.js";

export const REVOCATION_DOMAIN = "tempel/revocations/v1\0";

export async function signRevocationList(privateKey, { kid, seq, issued_at, next_update, revoked }) {
  const body = { kid, seq, issued_at, next_update, revoked };
  const sig = await signDomain(privateKey, REVOCATION_DOMAIN, utf8.encode(canonicalJson(body)));
  return { ...body, sig: b64url(sig) };
}

function shapeOk(list) {
  if (!list || typeof list !== "object") return false;
  const keys = Object.keys(list).sort().join(",");
  if (keys !== "issued_at,kid,next_update,revoked,seq,sig") return false;
  if (!/^[0-9a-f]{8}$/.test(list.kid)) return false;
  if (!Number.isSafeInteger(list.seq) || list.seq < 0) return false;
  if (typeof list.issued_at !== "string" || typeof list.next_update !== "string") return false;
  if (Number.isNaN(Date.parse(list.issued_at)) || Number.isNaN(Date.parse(list.next_update))) return false;
  if (!Array.isArray(list.revoked)) return false;
  return list.revoked.every((r) => r && /^[0-9a-f]{16}$/.test(r.card_id) && typeof r.at === "string"
    && typeof r.reason === "string" && r.reason.length <= 120 && Object.keys(r).length === 3);
}

/**
 * Check a list for one issuer. Returns {ok, reason?, list?, status?}.
 * status: "fresh" | "stale" (now > next_update ⇒ ordering fails closed, A12).
 */
export async function acceptRevocationList(list, { spki, kidHex, highestSeq = -1, minSeq = 0, now = Date.now() }) {
  if (!shapeOk(list)) return { ok: false, reason: "malformed revocation list" };
  if (list.kid !== kidHex) return { ok: false, reason: "revocation list is for another issuer" };
  const { sig, ...body } = list;
  let sigBytes;
  try { sigBytes = fromB64url(sig); } catch { return { ok: false, reason: "revocation list signature unreadable" }; }
  const key = await importSpki(spki);
  if (!(await verifyDomain(key, REVOCATION_DOMAIN, utf8.encode(canonicalJson(body)), sigBytes))) {
    return { ok: false, reason: "revocation list signature invalid" }; // A7
  }
  const floor = Math.max(highestSeq, minSeq);
  if (list.seq < floor) return { ok: false, reason: `revocation list replay (seq ${list.seq} < ${floor})` }; // A6, A15
  const status = now > Date.parse(list.next_update) ? "stale" : "fresh";
  return { ok: true, list, status };
}

export function findRevocation(list, cardId) {
  const id = typeof cardId === "string" ? cardId : hex(cardId);
  return list?.revoked?.find((r) => r.card_id === id) ?? null;
}

// The "kunci" QR: a signed pointer. 120 bytes without an explicit URL.
//   ver(1) flags(1) kid(4) card_id(8) iat(4) exp(4) caps(2) digest(32) [url_len(1) url(n)] sig(64)
// sig = ECDSA P-256/SHA-256 (raw r||s) over "tempel/card/v1\0" || every byte before sig.
// Printed as HTTPS://TEMPEL.EDYCU.DEV/K/<base32>; text form T1:<base45> for CLI/bridge/copy-paste.
import { base32Decode, base32Encode, base45Decode, base45Encode, concatBytes, hex, utf8 } from "./codecs.js";
import { signDomain } from "./crypto.js";

export const CARD_DOMAIN = "tempel/card/v1\0";
export const CARD_VERSION = 0x01;
export const FIXED_LEN = 56; // bytes before the optional URL and the signature
export const SIG_LEN = 64;
export const MAX_URL_BYTES = 96;
export const MAX_VALIDITY_SECONDS = 400 * 86400;
export const KUNCI_URL_PREFIX = "HTTPS://TEMPEL.EDYCU.DEV/K/";

export const FLAG = { EXPLICIT_URL: 1, BUNDLE_ON_PAPER: 2 };
export const CAPS = { offer: 1, hours: 2, order_wa: 4, location: 8, preorder: 16 };
export const CAPS_ALL = 31;

export function capsToList(caps) {
  return Object.entries(CAPS).filter(([, bit]) => caps & bit).map(([k]) => k);
}

export function mirrorIndexOf(flags) {
  return (flags >> 2) & 7;
}

function u32(n) {
  return Uint8Array.of((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
}
const readU32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];

/** Build the unsigned body of a pointer. */
export function encodePointerBody({ kid, cardId, iat, exp, caps, digest, mirrorIndex = 0, bundleOnPaper = true, url = null }) {
  if (kid?.length !== 4) throw new Error("card: kid must be 4 bytes");
  if (cardId?.length !== 8) throw new Error("card: card_id must be 8 bytes");
  if (digest?.length !== 32) throw new Error("card: digest must be 32 bytes");
  if (!Number.isInteger(iat) || !Number.isInteger(exp) || exp <= iat) throw new Error("card: bad iat/exp");
  if (exp - iat > MAX_VALIDITY_SECONDS) throw new Error("card: validity over 400 days");
  if (!Number.isInteger(caps) || caps < 0 || caps > CAPS_ALL) throw new Error("card: bad caps");
  if (!Number.isInteger(mirrorIndex) || mirrorIndex < 0 || mirrorIndex > 7) throw new Error("card: mirror index 0-7");
  let flags = (mirrorIndex << 2) | (bundleOnPaper ? FLAG.BUNDLE_ON_PAPER : 0);
  let urlPart = new Uint8Array(0);
  if (url) {
    if (!/^https:\/\/[^\s]+$/.test(url)) throw new Error("card: url must be https");
    const ub = utf8.encode(url);
    if (ub.length > MAX_URL_BYTES) throw new Error("card: url too long");
    urlPart = concatBytes(Uint8Array.of(ub.length), ub);
    flags |= FLAG.EXPLICIT_URL;
  }
  return concatBytes(
    Uint8Array.of(CARD_VERSION, flags), kid, cardId, u32(iat), u32(exp),
    Uint8Array.of((caps >> 8) & 255, caps & 255), digest, urlPart,
  );
}

export async function signPointer(privateKey, fields) {
  const body = encodePointerBody(fields);
  const sig = await signDomain(privateKey, CARD_DOMAIN, body);
  return concatBytes(body, sig);
}

/** Parse pointer bytes. Structural only — no signature check (see verify.js). */
export function parsePointer(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error("card: bytes expected");
  if (bytes.length < FIXED_LEN + SIG_LEN) throw new Error("card: too short");
  if (bytes[0] !== CARD_VERSION) throw new Error("card: unknown version");
  const flags = bytes[1];
  if (flags & 0b11100000) throw new Error("card: reserved flag bits set");
  let off = FIXED_LEN;
  let url = null;
  if (flags & FLAG.EXPLICIT_URL) {
    const n = bytes[off];
    if (!n || n > MAX_URL_BYTES) throw new Error("card: bad url length");
    url = utf8.decode(bytes.subarray(off + 1, off + 1 + n));
    if (!/^https:\/\/[^\s]+$/.test(url)) throw new Error("card: url must be https");
    off += 1 + n;
  }
  if (bytes.length !== off + SIG_LEN) throw new Error("card: wrong length");
  const caps = (bytes[22] << 8) | bytes[23];
  if (caps > CAPS_ALL) throw new Error("card: unknown caps bits");
  return {
    version: bytes[0],
    flags,
    mirrorIndex: mirrorIndexOf(flags),
    bundleOnPaper: Boolean(flags & FLAG.BUNDLE_ON_PAPER),
    kid: bytes.slice(2, 6),
    cardId: bytes.slice(6, 14),
    iat: readU32(bytes, 14),
    exp: readU32(bytes, 18),
    caps,
    digest: bytes.slice(24, 56),
    url,
    body: bytes.slice(0, off),
    sig: bytes.slice(off),
  };
}

export const pointerToText = (bytes) => `T1:${base45Encode(bytes)}`;
/** Printed kunci URL. `prefix` = a deployer's own verifier, ending in "/K/" (any host parses, see pointerFromText). */
export const pointerToUrl = (bytes, prefix = KUNCI_URL_PREFIX) => {
  if (!/^HTTPS:\/\/[A-Z0-9.-]+(?::\d+)?\/K\/$/.test(prefix)) throw new Error("kunci prefix must be HTTPS://<HOST>/K/ in upper case (QR alphanumeric mode)");
  return `${prefix}${base32Encode(bytes)}`;
};

/**
 * Accepts every printed/text form of a kunci: T1:<base45>, the /K/ URL (any case of scheme
 * and host), or a bare /K/<base32> path. Returns {bytes, form, host} — host is the URL's host
 * so a foreign-host card can be NAMED (F1) rather than silently followed.
 */
export function pointerFromText(text) {
  const t = String(text).trim();
  if (t.startsWith("T1:")) return { bytes: base45Decode(t.slice(3)), form: "T1", host: null };
  const m = /^(?:(https?):\/\/([^/\s]+))?\/K\/([A-Za-z2-7]+=*)$/i.exec(t);
  if (m) return { bytes: base32Decode(m[3]), form: "K", host: m[2] ? m[2].toLowerCase() : null, scheme: m[1]?.toLowerCase() ?? null };
  throw new Error("card: not a Tempel kunci (expected T1:… or …/K/…)");
}

export const cardIdHex = (p) => hex(p.cardId);

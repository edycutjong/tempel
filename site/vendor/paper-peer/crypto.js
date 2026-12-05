// WebCrypto helpers (browser and Node 22 share globalThis.crypto.subtle).
// ECDSA P-256 / SHA-256; signatures are raw r||s (IEEE P1363, 64 bytes), which is what
// WebCrypto produces natively.
import { b64, concatBytes, fromB64, utf8 } from "./codecs.js";

const subtle = () => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error("paper-peer: WebCrypto (crypto.subtle) is not available");
  return s;
};

const ALG = { name: "ECDSA", namedCurve: "P-256" };
const SIG = { name: "ECDSA", hash: "SHA-256" };

export async function sha256(bytes) {
  return new Uint8Array(await subtle().digest("SHA-256", bytes));
}

export async function generateIssuerKey({ extractable = false } = {}) {
  return subtle().generateKey(ALG, extractable, ["sign", "verify"]);
}

export async function exportSpki(publicKey) {
  return new Uint8Array(await subtle().exportKey("spki", publicKey));
}

export async function importSpki(spkiBytes) {
  return subtle().importKey("spki", spkiBytes, ALG, true, ["verify"]);
}

export async function importPrivateJwk(jwk, { extractable = false } = {}) {
  return subtle().importKey("jwk", jwk, ALG, extractable, ["sign"]);
}

export async function exportPrivateJwk(privateKey) {
  return subtle().exportKey("jwk", privateKey);
}

/** kid = first 4 bytes of SHA-256(SPKI DER). A kid is a lookup hint, never a trust decision. */
export async function kidOf(spkiBytes) {
  return (await sha256(spkiBytes)).slice(0, 4);
}

export async function signDomain(privateKey, domain, bytes) {
  const msg = concatBytes(utf8.encode(domain), bytes);
  return new Uint8Array(await subtle().sign(SIG, privateKey, msg));
}

export async function verifyDomain(publicKey, domain, bytes, sig) {
  if (!(sig instanceof Uint8Array) || sig.length !== 64) return false;
  const msg = concatBytes(utf8.encode(domain), bytes);
  try {
    return await subtle().verify(SIG, publicKey, sig, msg);
  } catch {
    return false;
  }
}

export const spkiToB64 = (spki) => b64(spki);
export const spkiFromB64 = (text) => fromB64(text);

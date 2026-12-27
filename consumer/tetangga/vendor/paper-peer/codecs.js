// Text codecs for paper: base45 (RFC 9285) for the T1:/B1: text forms, base32 (RFC 4648,
// uppercase, no padding) for the printed /K/ URL, plus hex. Dependency-free.

const B45 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
const B45_INDEX = new Map([...B45].map((c, i) => [c, i]));

export function base45Encode(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 2) {
    if (i + 1 < bytes.length) {
      let n = bytes[i] * 256 + bytes[i + 1];
      const c = n % 45; n = (n - c) / 45;
      const d = n % 45; const e = (n - d) / 45;
      out += B45[c] + B45[d] + B45[e];
    } else {
      const n = bytes[i];
      const c = n % 45; const d = (n - c) / 45;
      out += B45[c] + B45[d];
    }
  }
  return out;
}

export function base45Decode(text) {
  if (typeof text !== "string") throw new TypeError("base45: expected a string");
  if (text.length % 3 === 1) throw new Error("base45: invalid length");
  const vals = [...text].map((ch) => {
    const v = B45_INDEX.get(ch);
    if (v === undefined) throw new Error("base45: invalid character");
    return v;
  });
  const out = [];
  for (let i = 0; i < vals.length; i += 3) {
    if (i + 2 < vals.length) {
      const n = vals[i] + vals[i + 1] * 45 + vals[i + 2] * 2025;
      if (n > 0xffff) throw new Error("base45: triplet out of range");
      out.push(n >> 8, n & 0xff);
    } else {
      const n = vals[i] + vals[i + 1] * 45;
      if (n > 0xff) throw new Error("base45: pair out of range");
      out.push(n);
    }
  }
  return Uint8Array.from(out);
}

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const B32_INDEX = new Map([...B32].map((c, i) => [c, i]));

export function base32Encode(bytes) {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(buffer << (5 - bits)) & 31];
  return out;
}

/** Drop every trailing `ch` in one pass. A /x+$/ regex is quadratic on long runs of x in the middle of scanned text. */
export function trimTrailing(text, ch) {
  let end = text.length;
  while (end > 0 && text[end - 1] === ch) end--;
  return text.slice(0, end);
}

export function base32Decode(text) {
  if (typeof text !== "string") throw new TypeError("base32: expected a string");
  const clean = trimTrailing(text, "=").toUpperCase();
  // Valid unpadded lengths mod 8 are 0, 2, 4, 5, 7.
  if ([1, 3, 6].includes(clean.length % 8)) throw new Error("base32: invalid length");
  const out = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of clean) {
    const v = B32_INDEX.get(ch);
    if (v === undefined) throw new Error("base32: invalid character");
    buffer = (buffer << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((buffer >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
    buffer &= (1 << bits) - 1;
  }
  if (buffer !== 0) throw new Error("base32: non-zero trailing bits");
  return Uint8Array.from(out);
}

export function hex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(text) {
  if (!/^(?:[0-9a-f]{2})*$/i.test(text)) throw new Error("hex: invalid");
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function b64(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function fromB64(text) {
  const s = atob(text);
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

export function b64url(bytes) {
  return b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(text) {
  const t = text.replace(/-/g, "+").replace(/_/g, "/");
  return fromB64(t + "===".slice((t.length + 3) % 4));
}

export function concatBytes(...parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export const utf8 = {
  encode: (s) => new TextEncoder().encode(s),
  decode: (b) => new TextDecoder("utf-8", { fatal: true }).decode(b),
};

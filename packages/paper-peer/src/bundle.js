// The seller bundle: the stall's facts, printed on paper as the "isi" QR.
// Bytes on paper = 0x01 || deflate-raw(canonical JSON). The card's signed digest covers
// exactly these bytes, so any copy (paper, mirror, cache, re-upload) is accepted iff it
// hashes to the digest. Decoding is strict: unknown keys, out-of-range values and
// non-canonical JSON are rejected.
import { base45Decode, base45Encode, utf8 } from "./codecs.js";
import { sha256 } from "./crypto.js";

export const BUNDLE_VERSION_BYTE = 0x01;
export const TEMPLATE_VERSION = 1;
/** Upper bound on bundle bytes before inflate is trusted (decompression-bomb guard). */
export const MAX_BUNDLE_BYTES = 1200;
export const MAX_JSON_BYTES = 4096;

const KEYS = ["cur", "g", "l", "lang", "m", "n", "o", "p", "t", "w"];
const REQUIRED = ["cur", "m", "n", "o", "t", "w"];

/** Canonical JSON: sorted keys, no whitespace, integers only, NFC strings. */
export function canonicalJson(value) {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error("canonical: integers only");
    return String(value);
  }
  if (typeof value === "string") return JSON.stringify(value.normalize("NFC"));
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  throw new Error(`canonical: unsupported type ${typeof value}`);
}

const str = (v, max, name, { required = false } = {}) => {
  if (v === undefined && !required) return;
  if (typeof v !== "string") throw new Error(`bundle: ${name} must be a string`);
  if ([...v].length > max) throw new Error(`bundle: ${name} longer than ${max}`);
  if (v !== v.normalize("NFC")) throw new Error(`bundle: ${name} is not NFC`);
  // No control characters: printed text only.
  if (/[\u0000-\u001f\u007f]/.test(v)) throw new Error(`bundle: ${name} has control characters`);
  // Also refused: line/paragraph separators, bidi embeddings/overrides/isolates (text that renders in a
  // different order than it is stored), and lone surrogates (they make encodeURIComponent throw).
  if (/[\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(v)) throw new Error(`bundle: ${name} has separator or bidi control characters`);
  if (/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(v)) throw new Error(`bundle: ${name} has a lone surrogate`);
};

const int = (v, lo, hi, name) => {
  if (!Number.isSafeInteger(v) || v < lo || v > hi) throw new Error(`bundle: ${name} out of range`);
};

/** Throws on any schema violation; returns the bundle unchanged. */
export function validateBundle(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error("bundle: not an object");
  for (const k of Object.keys(b)) if (!KEYS.includes(k)) throw new Error(`bundle: unknown key ${k}`);
  for (const k of REQUIRED) if (!(k in b)) throw new Error(`bundle: missing ${k}`);
  if (b.t !== TEMPLATE_VERSION) throw new Error("bundle: unsupported template version");
  str(b.n, 48, "n", { required: true });
  if (!b.n.trim()) throw new Error("bundle: n is empty");
  str(b.g, 80, "g");
  str(b.l, 100, "l");
  str(b.lang, 8, "lang");
  str(b.p, 300, "p");
  if (b.cur !== "IDR") throw new Error("bundle: cur must be IDR");
  if (typeof b.w !== "string" || !/^[1-9][0-9]{7,14}$/.test(b.w)) throw new Error("bundle: w must be E.164 digits (8-15)");
  if (!Array.isArray(b.o) || b.o.length !== 3) throw new Error("bundle: o must be [open_min, close_min, closed_wd]");
  int(b.o[0], 0, 1439, "o.open");
  int(b.o[1], 0, 1439, "o.close");
  int(b.o[2], 0, 127, "o.closed_wd");
  if (b.o[0] === b.o[1]) throw new Error("bundle: o open equals close");
  if (!Array.isArray(b.m) || b.m.length < 1 || b.m.length > 12) throw new Error("bundle: m must have 1-12 items");
  const ids = new Set();
  for (const item of b.m) {
    if (!Array.isArray(item) || item.length !== 3) throw new Error("bundle: menu item must be [id, name, price]");
    str(item[0], 4, "m.id", { required: true });
    if (!/^[a-z0-9]{1,4}$/.test(item[0])) throw new Error("bundle: m.id must be [a-z0-9]{1,4}");
    if (ids.has(item[0])) throw new Error("bundle: duplicate menu id");
    ids.add(item[0]);
    str(item[1], 32, "m.name", { required: true });
    int(item[2], 0, 100_000_000, "m.price");
  }
  return b;
}

async function pump(stream, bytes) {
  const writer = stream.writable.getWriter();
  const written = writer.write(bytes).then(() => writer.close());
  written.catch(() => {}); // surfaced through the reader below
  const chunks = [];
  let total = 0;
  const reader = stream.readable.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_JSON_BYTES) { await reader.cancel(); throw new Error("bundle: inflated size over limit"); }
    chunks.push(value);
  }
  await written;
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

export async function deflateRaw(bytes) {
  return pump(new CompressionStream("deflate-raw"), bytes);
}

export async function inflateRaw(bytes) {
  return pump(new DecompressionStream("deflate-raw"), bytes);
}

/** bundle object → bytes on paper (0x01 || deflate-raw(canonical JSON)). */
export async function encodeBundle(bundle) {
  validateBundle(bundle);
  const json = utf8.encode(canonicalJson(bundle));
  if (json.length > MAX_JSON_BYTES) throw new Error("bundle: JSON over limit");
  const z = await deflateRaw(json);
  const out = new Uint8Array(1 + z.length);
  out[0] = BUNDLE_VERSION_BYTE;
  out.set(z, 1);
  if (out.length > MAX_BUNDLE_BYTES) throw new Error("bundle: over the printable size limit");
  return out;
}

/** bytes → bundle object. Strict: version byte, size, inflate, canonical form, schema. */
export async function decodeBundle(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 2) throw new Error("bundle: too short");
  if (bytes.length > MAX_BUNDLE_BYTES) throw new Error("bundle: over size limit");
  if (bytes[0] !== BUNDLE_VERSION_BYTE) throw new Error("bundle: unknown version byte");
  const json = utf8.decode(await inflateRaw(bytes.subarray(1)));
  const obj = JSON.parse(json);
  validateBundle(obj);
  if (canonicalJson(obj) !== json) throw new Error("bundle: JSON is not canonical");
  return obj;
}

export async function bundleDigest(bytes) {
  return sha256(bytes);
}

export const bundleToText = (bytes) => `B1:${base45Encode(bytes)}`;

export function bundleFromText(text) {
  const t = String(text).trim();
  if (!t.startsWith("B1:")) throw new Error("bundle text must start with B1:");
  return base45Decode(t.slice(3));
}

// ---- hours: the structured window `o` is the ONLY hours source; words are generated ----
const WD_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WD_ID = ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"];

export const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

export function hoursInWords(o, lang = "en") {
  const [open, close, closed] = o;
  const names = lang === "id" ? WD_ID : WD_EN;
  const closedDays = names.filter((_, i) => closed & (1 << i));
  const span = `${hhmm(open)}–${hhmm(close)} WIB${close < open ? (lang === "id" ? " (lewat tengah malam)" : " (past midnight)") : ""}`;
  if (!closedDays.length) return lang === "id" ? `buka ${span}, setiap hari` : `open ${span}, every day`;
  return lang === "id"
    ? `buka ${span}, tutup ${closedDays.join(", ")}`
    : `open ${span}, closed ${closedDays.join(", ")}`;
}

/** WIB (UTC+7, no DST) calendar date of a unix time, YYYY-MM-DD. */
export function wibDate(unixSeconds) {
  return new Date((unixSeconds + 7 * 3600) * 1000).toISOString().slice(0, 10);
}

// Measures what actually gets printed: QR version + module count (ECC M) for each card form,
// using qrcode 1.5.4 with explicit segments. Writes evidence/payload.json. Reproducible:
//   node bench/payload.mjs
import QRCode from "qrcode";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleFromText, encodeBundle, pointerFromText } from "../packages/paper-peer/src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ALNUM = /^[0-9A-Z $%*+\-./:]+$/;

function measure(text, mode) {
  const segs = mode === "byte" ? [{ data: Buffer.from(text, "utf8"), mode: "byte" }] : [{ data: text, mode: "alphanumeric" }];
  if (mode === "alphanumeric" && !ALNUM.test(text)) throw new Error("not QR-alphanumeric");
  const qr = QRCode.create(segs, { errorCorrectionLevel: "M" });
  return { chars: text.length, mode, version: qr.version, modules: qr.modules.size };
}

// Max-schema bundle: every string at its limit, 12 menu items — the /kartu cap candidate.
const maxBundle = {
  t: 1, n: "N".repeat(48), g: "G".repeat(80), l: "L".repeat(100), o: [360, 1260, 0], w: "628123456789012",
  lang: "id,en", cur: "IDR", p: "P".repeat(300),
  m: Array.from({ length: 12 }, (_, i) => [`i${i}`, `Menu item ${i} `.padEnd(32, "x"), 100000 + i]),
};
// Upper bound: every string at its limit, filled with pseudo-random syllables (deterministic
// PRNG), which deflate cannot shrink much — worse than any real seller's text.
let seed = 0x7e3c1;
const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
const SYL = ["ba", "ka", "ma", "sa", "ta", "ra", "nu", "di", "go", "re", "te", "pe", "lo", "ng", "ji", "wu", "ye", "ch", "zo", "fi"];
const text = (n) => { let s = ""; while (s.length < n) s += rnd() < 0.15 ? " " : SYL[Math.floor(rnd() * SYL.length)]; return s.slice(0, n).trim().padEnd(n, "x"); };
const realisticMax = {
  t: 1, n: text(48), g: text(80), l: text(100), o: [360, 1260, 0], w: "628123456789012",
  lang: "id,en", cur: "IDR", p: text(300),
  m: Array.from({ length: 12 }, (_, i) => [`i${i}`, text(32), 1000 * (i + 3) + 500]),
};

const rows = [];
for (const f of readdirSync(join(ROOT, "site/judge/cards")).filter((x) => x.endsWith(".json")).sort()) {
  const card = JSON.parse(readFileSync(join(ROOT, "site/judge/cards", f), "utf8"));
  const pointer = pointerFromText(card.t1).bytes;
  const bundle = bundleFromText(card.b1);
  rows.push({ card: card.label, form: "kunci /K/ URL (printed)", pointer_bytes: pointer.length, ...measure(card.kunci_url, "alphanumeric") });
  rows.push({ card: card.label, form: "kunci mixed-case URL (byte-mode fallback)", ...measure(card.kunci_url.replace("HTTPS://TEMPEL.EDYCU.DEV", "https://tempel.edycu.dev"), "byte") });
  rows.push({ card: card.label, form: "kunci T1: base45 text", ...measure(card.t1, "alphanumeric") });
  rows.push({ card: card.label, form: "isi B1: base45 bundle", bundle_bytes: bundle.length, ...measure(card.b1, "alphanumeric") });
}
for (const [name, b] of [["max-schema (repetitive)", maxBundle], ["max-schema (pseudo-random syllables)", realisticMax]]) {
  const bytes = await encodeBundle(b);
  const { base45Encode } = await import("../packages/paper-peer/src/codecs.js");
  rows.push({ card: name, form: "isi B1: base45 bundle", bundle_bytes: bytes.length, ...measure(`B1:${base45Encode(bytes)}`, "alphanumeric") });
}

const out = { measured_at: new Date().toISOString(), tool: "qrcode@1.5.4 QRCode.create, ECC M, explicit segment mode", node: process.version, rows };
writeFileSync(join(ROOT, "evidence/payload.json"), `${JSON.stringify(out, null, 2)}\n`);
for (const r of rows) console.log(`${r.card.padEnd(26)} ${r.form.padEnd(42)} ${String(r.chars).padStart(4)} chars  v${r.version} / ${r.modules} modules${r.bundle_bytes ? `  (${r.bundle_bytes} B bundle)` : ""}`);

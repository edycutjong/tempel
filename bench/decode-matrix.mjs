// Decode matrix — SIMULATION (no printer, copier or phone is involved; real-device rows come only
// from the builder, still to be measured on real hardware). Renders A5 cards with the site's own renderer, degrades them in
// Chromium canvas (print resolution, blur, toner contrast, noise, speckle, dropout, rotation,
// JPEG, downscale) and decodes each frame with the site's own decoder (site/js/qr.js): once with
// BarcodeDetector when Chromium exposes it, once jsQR-only. Both codes of a card are in one frame;
// the decoder reads halves of the fixed A5 layout when one pass finds fewer than two.
//   node bench/decode-matrix.mjs   → evidence/decode-matrix.json + site/judge/cards/C1COPY.png
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8193;
const server = spawn(process.execPath, [join(ROOT, "scripts/serve-local.mjs"), "--port", String(PORT)], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 900));
const browser = await chromium.launch();
const started = new Date().toISOString();
let result;
try {
  const page = await browser.newPage();
  await page.goto(`http://localhost:${PORT}/kartu`);
  await page.waitForSelector("body[data-ready='1']");
  result = await page.evaluate(async () => {
    const { renderSheet, rasterSheet } = await import("/js/sheet.js");
    const qr = await import("/js/qr.js");
    const pp = await import("/vendor/paper-peer/index.js");
    const hasNative = "BarcodeDetector" in globalThis && (await globalThis.BarcodeDetector.getSupportedFormats?.() || []).includes("qr_code");

    // Deterministic noise.
    let seed = 1234567;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
    const gauss = () => { let s = 0; for (let i = 0; i < 4; i++) s += rnd(); return (s - 2) / 0.577; };
    const mk = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d", { willReadFrequently: true }); x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); return [c, x]; };
    function transform(src, { w = src.width, h = src.height, rot = 0, blur = 0, contrast = 1, brightness = 1, scale = 1 } = {}) {
      const [c, x] = mk(w, h);
      x.filter = `blur(${blur}px) contrast(${contrast}) brightness(${brightness})`;
      x.translate(w / 2, h / 2); x.rotate((rot * Math.PI) / 180); x.scale(scale * (w / src.width), scale * (w / src.width));
      x.drawImage(src, -src.width / 2, -src.height / 2);
      return c;
    }
    function pixels(c, { noise = 0, toner = false, speckle = 0, dropout = 0 }) {
      const x = c.getContext("2d", { willReadFrequently: true });
      const img = x.getImageData(0, 0, c.width, c.height);
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        let v = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        if (toner) v = v < 150 ? v * 0.55 : Math.min(255, v * 1.06 + 6);
        v += gauss() * noise;
        const r = rnd();
        if (r < speckle) v = 20; else if (r < speckle + dropout) v = 245;
        v = Math.max(0, Math.min(255, v));
        d[i] = d[i + 1] = d[i + 2] = v;
      }
      x.putImageData(img, 0, 0);
      return c;
    }
    const copyGen = (c) => pixels(transform(c, { rot: 0.7, blur: 1.0, contrast: 1.3, brightness: 1.03, scale: 0.992 }), { noise: 14, toner: true, speckle: 0.0015, dropout: 0.003 });
    async function jpeg(c, q) {
      const url = c.toDataURL("image/jpeg", q);
      const img = await qr.loadImage(url);
      const [o, x] = mk(c.width, c.height); x.drawImage(img, 0, 0); return o;
    }
    function capture(c, width) { return transform(c, { w: width, h: Math.round(width * c.height / c.width) }); }
    function webcam480(c) {
      // A 640×480 frame with the sheet filling ~90% of its height, slight blur, JPEG.
      const [f, x] = mk(640, 480);
      x.fillStyle = "#6b6a64"; x.fillRect(0, 0, 640, 480);
      const h = 432, w = Math.round(h * c.width / c.height);
      x.filter = "blur(0.6px)";
      x.drawImage(c, (640 - w) / 2, 24, w, h);
      return f;
    }

    async function decodeBoth(canvas, card, forceJsqr) {
      globalThis.__tempelForceJsqr = forceJsqr;
      const t0 = performance.now();
      const d = await qr.decodeCodes(canvas);
      globalThis.__tempelForceJsqr = false;
      const kunci = d.texts.some((t) => t.toUpperCase() === card.kunci.toUpperCase());
      const isi = d.texts.includes(card.isi);
      return { kunci, isi, engine: d.engine, ms: Math.round(performance.now() - t0) };
    }

    // Cards: the demo deck C1 (as shipped) + synthetic bundles at growing sizes (throwaway key)
    // up to the all-fields-at-limit upper bound.
    const keys = await pp.generateIssuerKey();
    const spki = await pp.exportSpki(keys.publicKey);
    const c1 = await (await fetch("/judge/cards/C1.json")).json();
    const c1Bundle = await pp.decodeBundle(pp.bundleFromText(c1.b1));
    const cards = [{ label: "C1", bundle: c1Bundle, kunci: c1.kunci_url, isi: c1.b1, card_id: c1.card_id, issuer: c1.issuer }];
    const letters = "abcdefghijklmnopqrstuvwxyz";
    const word = (n) => Array.from({ length: n }, () => letters[Math.floor(rnd() * 26)]).join("");
    for (const items of [10, 12]) {
      for (const pol of [120, 300]) {
        const m = Array.from({ length: items }, (_, i) => [`i${i}`, `${word(6)} ${word(7)} ${word(5)}`.slice(0, 22 + (items > 10 ? 10 : 0)), 1000 + Math.floor(rnd() * 90000)]);
        const b = { t: 1, n: `${word(8)} ${word(9)} ${word(6)}`.slice(0, 40), g: word(70).slice(0, 80), l: word(90).slice(0, 100), o: [360, 1260, 0], w: "628000000009", lang: "id,en", cur: "IDR", m, p: word(pol) };
        const issued = await pp.issueCard({ privateKey: keys.privateKey, spki, bundle: b, caps: 31, iat: 1764954000, exp: 1764954000 + 86400 * 180 });
        cards.push({ label: `S${issued.bundleBytes.length}`, bundle: b, kunci: issued.kunciUrl, isi: issued.b1, card_id: issued.cardId, issuer: "Bench throwaway issuer", bytes: issued.bundleBytes.length });
      }
    }
    for (const c of cards) {
      c.bytes ??= pp.bundleFromText(c.isi).length;
      c.kunci_version = qr.qrMatrix(c.kunci).version;
      c.isi_version = qr.qrMatrix(c.isi).version;
    }

    const rows = [];
    let copy2Png = null;
    for (const card of cards) {
      // Printed dates come from the card's own signed pointer, so the sheet never prints a date its codes do not carry.
      const signed = pp.parsePointer(pp.pointerFromText(card.kunci).bytes);
      const svg = renderSheet({ bundle: card.bundle, kunci: card.kunci, isi: card.isi, card_id: card.card_id, issuer: card.issuer, iat: signed.iat, exp: signed.exp, caps: signed.caps, band: "DEMO" });
      const laser = await rasterSheet(svg, 1748); // 300 dpi across A5 width
      const inkjet = pixels(transform(await rasterSheet(svg, 874), { rot: 7, blur: 0.7, contrast: 1.1, scale: 0.86 }), { noise: 10, toner: false });
      const profiles = [["laser 300 dpi", laser], ["inkjet 150 dpi + 7° rotation", inkjet]];
      let g = laser;
      for (let gen = 1; gen <= 3; gen++) { g = copyGen(g); profiles.push([`photocopy gen ${gen}`, g]); }
      for (const [profile, img] of profiles) {
        for (const [cap, frame] of [["capture 1280 px + JPEG q0.8", await jpeg(capture(img, 1280), 0.8)], ["webcam 640×480 + JPEG q0.7", await jpeg(webcam480(img), 0.7)]]) {
          for (const forceJsqr of hasNative ? [false, true] : [true]) {
            const r = await decodeBoth(frame, card, forceJsqr);
            rows.push({ card: card.label, isi_bytes: card.bytes, kunci_qr_version: card.kunci_version, isi_qr_version: card.isi_version, profile, capture: cap, decoder: forceJsqr ? "jsQR only (BarcodeDetector deleted)" : "BarcodeDetector first", engine_used: r.engine, kunci: r.kunci, isi: r.isi, ms: r.ms });
          }
        }
        if (card.label === "C1" && profile === "photocopy gen 2") copy2Png = capture(img, 1000).toDataURL("image/png");
      }
    }
    return { hasNative, rows, copy2Png, cards: cards.map(({ label, bytes, kunci_version, isi_version }) => ({ label, isi_bytes: bytes, kunci_qr_version: kunci_version, isi_qr_version: isi_version })) };
  });
} finally {
  await browser.close();
  server.kill();
}

const { rows, cards, hasNative } = result;
writeFileSync(join(ROOT, "site/judge/cards/C1COPY.png"), Buffer.from(result.copy2Png.split(",")[1], "base64"));
// Cap: the largest isi that BOTH codes decode for, jsQR-only, at 1280 px capture, through photocopy gen 2.
const ok = (card, profile) => rows.filter((r) => r.card === card && r.profile === profile && r.capture.startsWith("capture 1280") && r.decoder.startsWith("jsQR")).every((r) => r.kunci && r.isi);
const passing = cards.filter((c) => ["laser 300 dpi", "photocopy gen 1", "photocopy gen 2"].every((p) => ok(c.label, p)));
const cap = passing.length ? Math.max(...passing.map((c) => c.isi_bytes)) : null;
const summary = {};
for (const r of rows) {
  const k = `${r.card} | ${r.profile} | ${r.capture} | ${r.decoder}`;
  summary[k] = `${r.kunci ? "kunci ✓" : "kunci ✗"} ${r.isi ? "isi ✓" : "isi ✗"}`;
}
const out = {
  label: "SIMULATION — Chromium canvas degradations, not a real printer, copier or camera (real rows still to be measured on real hardware)",
  generated_at: started, chromium: browser.version?.() ?? null, barcode_detector_available: hasNative,
  method: "bench/decode-matrix.mjs: site/js/sheet.js renders the A5 sheet; canvas filters simulate print + copy generations (blur 1.0 px, contrast 1.3, toner threshold, Gaussian noise σ14, 0.15% speckle, 0.3% dropout, 0.7° skew per generation); frames decoded by site/js/qr.js",
  cards,
  kartu_cap_bytes: cap,
  kartu_cap_rule: "largest isi bundle for which kunci AND isi decode jsQR-only at 1280 px capture on laser, photocopy gen 1 and gen 2",
  rows, summary,
};
writeFileSync(join(ROOT, "evidence/decode-matrix.json"), `${JSON.stringify(out, null, 1)}\n`);
const tally = (pred) => rows.filter(pred).length;
console.log(`rows ${rows.length} · BarcodeDetector ${hasNative ? "available" : "not exposed"} · both codes decoded in ${tally((r) => r.kunci && r.isi)} rows · cap ${cap} B`);
for (const c of cards) console.log(`${c.label.padEnd(6)} isi ${c.isi_bytes} B v${c.isi_qr_version}: ${["laser 300 dpi", "photocopy gen 1", "photocopy gen 2", "photocopy gen 3"].map((p) => `${p.replace("photocopy ", "")} ${ok(c.label, p) ? "✓" : "✗"}`).join("  ")}`);


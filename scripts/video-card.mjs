// The demo video's card: Bu Sari's DEMO card, second print (card id c1a0000000000002), issued with the
// real demo issuer key (~/.config/tempel/demo-issuer.jwk, never in the tree). Same bundle, caps and dates
// as C1, so the judge deck stays untouched: the video revokes THIS card, never C1.
// Renders it with the site's own A5 renderer (site/js/sheet.js) and runs the SAME photocopy simulation
// as bench/decode-matrix.mjs (two copy generations, canvas filters; no printer or copier involved),
// then decodes both images with the site's own decoder, jsQR only.
//   node scripts/video-card.mjs [--force]  → evidence/video/V1.json, V1.png (laser 300 dpi),
//                                             V1COPY.png (SIMULATED photocopy gen 2), video-card.json
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { importPrivateJwk, issueCard, fromB64 } from "../packages/paper-peer/src/index.js";
import { DEMO_SELLERS, DEMO_IAT, DEMO_EXP } from "./demo-sellers.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "evidence/video");
const CARD_ID = "c1a0000000000002";
mkdirSync(OUT, { recursive: true });

const trust = JSON.parse(readFileSync(join(ROOT, "site/trust/issuers.json"), "utf8"));
const demo = trust.issuers.find((i) => i.name.startsWith("Tempel Demo Issuer"));
const cardFile = join(OUT, "V1.json");
let card;
if (existsSync(cardFile) && !process.argv.includes("--force")) {
  card = JSON.parse(readFileSync(cardFile, "utf8"));
} else {
  const s = DEMO_SELLERS.C1;
  const privateKey = await importPrivateJwk(JSON.parse(readFileSync(join(homedir(), ".config/tempel/demo-issuer.jwk"), "utf8")));
  const issued = await issueCard({ privateKey, spki: fromB64(demo.spki_b64), bundle: s.bundle, caps: s.caps, iat: DEMO_IAT, exp: DEMO_EXP, cardId: CARD_ID, mirrorIndex: s.mirrorIndex });
  card = { label: "V1", card_id: issued.cardId, kid: issued.kid, seller: s.bundle.n, kunci_url: issued.kunciUrl, t1: issued.t1, b1: issued.b1, issuer: demo.name, mirror: demo.mirrors[s.mirrorIndex],
    note: "Demo video card: C1's bundle re-issued under a new card id (second print). The video revokes this card on the live demo list; C1 is never revoked." };
  writeFileSync(cardFile, `${JSON.stringify(card, null, 2)}\n`);
}

const PORT = 8196;
const server = spawn(process.execPath, [join(ROOT, "scripts/serve-local.mjs"), "--port", String(PORT)], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 900));
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(`http://localhost:${PORT}/kartu`);
  await page.waitForSelector("body[data-ready='1']");
  const r = await page.evaluate(async (card) => {
    const { renderSheet, rasterSheet } = await import("/js/sheet.js");
    const qr = await import("/js/qr.js");
    const pp = await import("/vendor/paper-peer/index.js");
    // ---- copied verbatim from bench/decode-matrix.mjs (same seed, same filters) ----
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
    // ---- end copy ----
    const signed = pp.parsePointer(pp.pointerFromText(card.kunci_url).bytes);
    const bundle = await pp.decodeBundle(pp.bundleFromText(card.b1));
    const svg = renderSheet({ bundle, kunci: card.kunci_url, isi: card.b1, card_id: card.card_id, issuer: card.issuer, iat: signed.iat, exp: signed.exp, caps: signed.caps, band: "DEMO" });
    const laser = await rasterSheet(svg, 1748);
    const gen2 = copyGen(copyGen(laser));
    const decode = async (c) => { globalThis.__tempelForceJsqr = true; const d = await qr.decodeCodes(c); globalThis.__tempelForceJsqr = false; return { kunci: d.texts.some((t) => t.toUpperCase() === card.kunci_url.toUpperCase()), isi: d.texts.includes(card.b1), engine: d.engine }; };
    return { laser: laser.toDataURL("image/png"), copy: gen2.toDataURL("image/png"), w: laser.width, h: laser.height, decodeLaser: await decode(laser), decodeCopy: await decode(gen2),
      isi_bytes: pp.bundleFromText(card.b1).length, kunci_qr_version: qr.qrMatrix(card.kunci_url).version, isi_qr_version: qr.qrMatrix(card.b1).version };
  }, card);
  writeFileSync(join(OUT, "V1.png"), Buffer.from(r.laser.split(",")[1], "base64"));
  writeFileSync(join(OUT, "V1COPY.png"), Buffer.from(r.copy.split(",")[1], "base64"));
  const out = { generated_at: new Date().toISOString(), card_id: card.card_id, kid: card.kid, seller: card.seller, issuer: card.issuer, size_px: [r.w, r.h],
    isi_bytes: r.isi_bytes, kunci_qr_version: r.kunci_qr_version, isi_qr_version: r.isi_qr_version,
    copy_model: "SIMULATION — bench/decode-matrix.mjs copyGen applied twice (photocopy gen 2) to the 300 dpi render; no printer or copier",
    decode_jsqr_only: { "V1.png (laser 300 dpi render)": r.decodeLaser, "V1COPY.png (simulated photocopy gen 2)": r.decodeCopy } };
  writeFileSync(join(OUT, "video-card.json"), `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify(out, null, 1));
} finally {
  await browser.close();
  server.kill();
}

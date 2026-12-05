// Renders every judge-deck card (site/judge/cards/<label>.json) to site/judge/cards/<label>.png
// with the SAME A5 renderer the page uses (site/js/sheet.js → rasterSheet), in Chromium, under
// the site's real CSP. These PNGs are what the deck feeds to the decoder and what
// bench/decode-matrix.mjs degrades.
//   node scripts/render-cards.mjs   (starts scripts/serve-local.mjs itself)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8191;
const server = spawn(process.execPath, [join(ROOT, "scripts/serve-local.mjs"), "--port", String(PORT)], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 900));
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(`http://localhost:${PORT}/kartu`);
  await page.waitForSelector("body[data-ready='1']");
  const labels = readdirSync(join(ROOT, "site/judge/cards")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
  for (const label of labels) {
    const dataUrl = await page.evaluate(async (label) => {
      const { renderSheet, rasterSheet } = await import("/js/sheet.js");
      const pp = await import("/vendor/paper-peer/index.js");
      const card = await (await fetch(`/judge/cards/${label}.json`)).json();
      const bundle = await pp.decodeBundle(pp.bundleFromText(card.b1));
      let iat = null, exp = null, caps = 15;
      try { const p = pp.parsePointer(pp.pointerFromText(card.kunci_url).bytes); iat = p.iat; exp = p.exp; caps = p.caps; } catch {}
      const svg = renderSheet({ bundle, kunci: card.kunci_url, isi: card.b1, card_id: card.card_id, issuer: card.issuer, iat, exp, caps, band: "DEMO" });
      const canvas = await rasterSheet(svg, 1000);
      return canvas.toDataURL("image/png");
    }, label);
    writeFileSync(join(ROOT, "site/judge/cards", `${label}.png`), Buffer.from(dataUrl.split(",")[1], "base64"));
    console.log(`${label}.png`);
  }
} finally {
  await browser.close();
  server.kill();
}

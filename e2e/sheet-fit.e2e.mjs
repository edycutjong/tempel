// A card at the form's limits must never print its menu over the big code (isi).
// Renders the A5 sheet in Chrome, measures the lowest menu text and decodes both codes.
//   node e2e/sheet-fit.e2e.mjs [--dump file]   (starts scripts/serve-local.mjs itself; PW_CHANNEL=chrome uses an installed Google Chrome)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8193;
const server = spawn(process.execPath, [join(ROOT, "scripts/serve-local.mjs"), "--port", String(PORT)], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 900));
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
let failed = 0;
try {
  const page = await browser.newPage();
  await page.goto(`http://localhost:${PORT}/kartu`);
  await page.waitForSelector("body[data-ready='1']");
  const out = await page.evaluate(async () => {
    const { renderSheet, rasterSheet } = await import("/js/sheet.js");
    const { decodeCodes } = await import("/js/qr.js");
    const pp = await import("/vendor/paper-peer/index.js");
    const rows = [];
    const long = (s, n) => s.repeat(20).slice(0, n).trim();
    for (const n of [1, 4, 8, 9, 10, 12]) for (const wide of [false, true]) {
      const bundle = { t: 1, n: wide ? long("Warung Nasi Campur ", 48) : "Warung Uji", g: wide ? long("nasi soto jus ", 80) : "Nasi", l: wide ? long("dekat pos ronda ", 100) : "Pasar", o: [540, 1200, 0], w: "628000000007", lang: "id,en", cur: "IDR", m: Array.from({ length: n }, (_, i) => [`m${i + 1}`, `Menu nomor ${i + 1}`, 1000 * (i + 1)]) };
      const isi = pp.bundleToText(await pp.encodeBundle(bundle));
      const kunci = "HTTPS://TEMPEL.EDYCU.DEV/K/PREVIEWNOTSIGNED";
      const svg = renderSheet({ bundle, kunci, isi, card_id: "test", issuer: "Test", iat: 1766800000, exp: null, caps: 31, band: null });
      const ys = [...svg.querySelectorAll(".s-item,.s-hours")].map((t) => Number(t.getAttribute("y")));
      const gaps = ys.slice(1).map((y, i) => y - ys[i]);
      const { texts } = await decodeCodes(await rasterSheet(svg, 1200));
      rows.push({ items: n, wide, lowest: Math.max(...ys), minGap: gaps.length ? Math.min(...gaps) : null, both: texts.some((t) => t === kunci) && texts.some((t) => t === isi) });
    }
    const deck = {};
    for (const label of ["C1", "C1NM", "C2", "C2V", "C3", "C4", "F1", "F2", "F3", "F4"]) {
      const card = await (await fetch(`/judge/cards/${label}.json`)).json();
      const bundle = await pp.decodeBundle(pp.bundleFromText(card.b1));
      deck[label] = renderSheet({ bundle, kunci: card.kunci_url, isi: card.b1, card_id: card.card_id, issuer: card.issuer, iat: 1766800000, exp: null, caps: 31, band: "DEMO" }).outerHTML.replace(/nameclip\d+/g, "nameclip");
    }
    return { rows, deck };
  });
  for (const r of out.rows) {
    const ok = r.lowest <= 107.01 && (r.minGap === null || r.minGap >= 3.3) && r.both;
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${r.items} items${r.wide ? ", longest texts" : ""}: lowest text ${r.lowest.toFixed(1)} mm (limit 107), smallest row gap ${r.minGap?.toFixed(2)} mm, both codes decode ${r.both}`);
  }
  const i = process.argv.indexOf("--dump");
  if (i > 0) writeFileSync(process.argv[i + 1], JSON.stringify(out.deck));
} finally {
  await browser.close();
  server.kill();
}
process.exit(failed ? 1 : 0);

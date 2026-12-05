// Scan-to-stamp timing in Chromium on the deck images (recorded frames, not a live camera):
// decode (BarcodeDetector first, and jsQR only) + verify (signature, digest, expiry and the issuer's
// signed revocation list — fetched live from tempel.edycu.dev, so verify_ms includes that request).
// Real-phone timing comes only from the human.  node bench/verify.mjs → evidence/verify-bench.json
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNS = 15;
const server = spawn(process.execPath, [join(ROOT, "scripts/serve-local.mjs"), "--port", "8196"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 900));
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto("http://localhost:8196/");
  await page.waitForSelector("body[data-ready='1']");
  const res = await page.evaluate(async (RUNS) => {
    const qr = await import("/js/qr.js");
    const m = window.__tempel.market;
    const out = {};
    for (const decoder of ["BarcodeDetector first", "jsQR only"]) {
      globalThis.__tempelForceJsqr = decoder === "jsQR only";
      for (const label of ["C1", "C2", "C3", "C1COPY"]) {
        const img = await qr.loadImage(`/judge/cards/${label}.png`);
        const rows = [];
        for (let i = 0; i < RUNS; i++) {
          const t0 = performance.now();
          const d = await qr.decodeCodes(img);
          const t1 = performance.now();
          const kunci = d.texts.find((t) => !t.startsWith("B1:"));
          const isi = d.texts.find((t) => t.startsWith("B1:"));
          const v = await m.verify({ text: kunci, bundle: isi });
          const t2 = performance.now();
          rows.push({ decode_ms: t1 - t0, verify_ms: t2 - t1, total_ms: t2 - t0, state: v.state, engine: d.engine });
        }
        out[`${decoder} | ${label}`] = rows;
      }
    }
    globalThis.__tempelForceJsqr = false;
    return out;
  }, RUNS);
  const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]); };
  const summary = Object.fromEntries(Object.entries(res).map(([k, rows]) => [k, {
    runs: rows.length, states: [...new Set(rows.map((r) => r.state))], engine: [...new Set(rows.map((r) => r.engine))],
    decode_p50: pct(rows.map((r) => r.decode_ms), 50), decode_p95: pct(rows.map((r) => r.decode_ms), 95),
    verify_p50: pct(rows.map((r) => r.verify_ms), 50), verify_p95: pct(rows.map((r) => r.verify_ms), 95),
    total_p50: pct(rows.map((r) => r.total_ms), 50), total_p95: pct(rows.map((r) => r.total_ms), 95),
  }]));
  const out = { label: "Chromium (Playwright, this Mac) on recorded deck images 1000 px wide; verify includes one live revocation-list fetch; NOT a phone", run_at: new Date().toISOString(), chromium: browser.version(), summary };
  writeFileSync(join(ROOT, "evidence/verify-bench.json"), `${JSON.stringify(out, null, 2)}\n`);
  for (const [k, v] of Object.entries(summary)) console.log(`${k.padEnd(32)} ${v.states.join(",")} total p50 ${v.total_p50} ms p95 ${v.total_p95} ms (decode p50 ${v.decode_p50}, verify p50 ${v.verify_p50})`);
} finally {
  await browser.close();
  server.kill();
}

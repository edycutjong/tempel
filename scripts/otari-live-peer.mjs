// Real model + real pinned peer on the LIVE origin (https://tempel.edycu.dev, real CSP + Trusted Types,
// unmodified sponsor runtime): the buyer asks a question only the stall can answer; the real model
// (Otari, key from ~/.config/otari, never written anywhere) calls lapak_1; Tempel's resolver verifies,
// pins and binds C1; the runtime runs the lapak peer from the SW pin. The revocation list is the
// LIVE signed list. The consent card is answered "allow" by the harness (recorded).
//   node scripts/otari-live-peer.mjs [--model google/gemini-3.7-flash] → evidence/otari-live-peer.json
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(readFileSync(join(homedir(), ".config/otari/otari.env"), "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
const ROUTER = (env.OTARI_BASE_URL || "https://api.otari.ai/api/v1").replace(/\/$/, "");
const mi = process.argv.indexOf("--model");
const MODEL = mi > 0 ? process.argv[mi + 1] : "google/gemini-3.7-flash";
const C1 = JSON.parse(readFileSync(join(ROOT, "site/judge/cards/C1.json"), "utf8"));
const QUESTION = "Tolong tanya langsung ke warung Bu Sari (slot 1): kalau saya mau pesan 12 porsi nasi uduk untuk besok pagi, ada syaratnya?";

const browser = await chromium.launch();
const ctx = await browser.newContext({ serviceWorkers: "allow" });
const kartu = [];
const routerCalls = [];
ctx.on("response", (r) => { if (/kartu-\d\.edycu\.dev/.test(r.url())) kartu.push({ path: new URL(r.url()).pathname, status: r.status(), fromSW: r.fromServiceWorker() }); });
ctx.on("request", (q) => {
  if (!q.url().startsWith(`${ROUTER}/chat/completions`)) return;
  try { const b = JSON.parse(q.postData() || "{}"); const sys = String(b.messages?.[0]?.content || ""); routerCalls.push({ model: b.model, agent: /stall agent/.test(sys) ? "lapak" : /cashier/.test(sys) ? "kasir" : "pasar" }); } catch {}
});
const page = await ctx.newPage();
const violations = [];
page.on("console", (m) => { if (/Content Security Policy|Trusted Type/i.test(m.text())) violations.push(m.text().slice(0, 200)); });
await page.goto("https://tempel.edycu.dev/");
await page.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 30000 });
const out = await page.evaluate(async ({ card, key, router, model, q }) => {
  const { Engine } = await import("/runtime/engine.js");
  const { TraceBus } = await import("/runtime/trace.js");
  const { App } = await import("/js/app.js");
  const { wireEngine } = await import("/js/runtime-wiring.js");
  await App.ready;
  const v = (await App.page.loadCard({ text: card.kunci_url, bundle: card.b1 })).verdict;
  const engine = new Engine({ originUrl: `${location.origin}/`, trace: new TraceBus(), byokKey: key, routerOverride: router, modelOverride: model });
  const consents = [];
  engine.onConsent = async (info) => { consents.push({ peerOrigin: info.peerOrigin, label: info.peerLabel, request: String(info.requestText || "").slice(0, 140) }); return "allow"; };
  const log = [];
  wireEngine(engine, App.page, { log: (e) => log.push(e) });
  await engine.loadTop();
  let reply;
  try { reply = (await engine.runTurn(q)).text; } catch (e) { reply = `ERROR: ${e.message}`; }
  return { state: v.state, revocation: v.revocation?.status, seq: v.revocation?.seq, reply, consents, log };
}, { card: C1, key: env.OTARI_API_KEY, router: ROUTER, model: MODEL, q: QUESTION });
await browser.close();
const evidence = { ran_at: new Date().toISOString(), origin: "https://tempel.edycu.dev", router: ROUTER, model: MODEL, question: QUESTION, ...out, routerCalls, kartu, violations };
writeFileSync(join(ROOT, "evidence/otari-live-peer.json"), `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify({ state: out.state, revocation: out.revocation, agents: routerCalls.map((c) => c.agent), consents: out.consents, kartu, violations, reply: String(out.reply).slice(0, 500) }, null, 1));

// Real-model smoke test: the UNMODIFIED sponsor runtime (site/runtime) runs Tempel's pasar
// network in headless Chromium against the real Otari router, with the three demo cards
// verified by the real gate. Cases from specs (E1, E4, E9). The key comes from
// ~/.config/otari/otari.env (OTARI_API_KEY, OTARI_BASE_URL) and is never written anywhere.
// Revocation lists are REAL signed lists (demo issuer key, ~/.config/tempel/), served to the
// page by Playwright in place of the not-yet-deployed /api/trust/revocations endpoint.
//   node scripts/otari-smoke.mjs [--model alibaba/qwen3.8-flash]  → evidence/otari-smoke.json + .txt
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { importPrivateJwk, signRevocationList } from "../packages/paper-peer/src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "site");
const env = Object.fromEntries(readFileSync(join(homedir(), ".config/otari/otari.env"), "utf8").split("\n").filter((l) => l.includes("=")).map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")]; }));
const KEY = env.OTARI_API_KEY;
const ROUTER = (env.OTARI_BASE_URL || "https://api.otari.ai/api/v1").replace(/\/$/, "");
const modelArg = process.argv.indexOf("--model");
const MODEL = modelArg > 0 ? process.argv[modelArg + 1] : "";
const SUFFIX = MODEL ? `-${MODEL.replace(/[^a-z0-9.]+/gi, "_")}` : "";
if (!KEY) throw new Error("OTARI_API_KEY missing in ~/.config/otari/otari.env");

// --- static server for site/ (same files the deploy serves) ---
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".css": "text/css", ".hocon": "text/plain" };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^\/+/, "");
  let file = join(SITE, path || "index.html");
  if (!file.startsWith(SITE)) { res.writeHead(403).end(); return; }
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "access-control-allow-origin": "*" });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(8187, "127.0.0.1", r));
const ORIGIN = "http://localhost:8187";

// --- real signed revocation lists ---
const trust = JSON.parse(readFileSync(join(SITE, "trust/issuers.json"), "utf8"));
const demo = trust.issuers.find((i) => i.name.startsWith("Tempel Demo Issuer"));
const demoKey = await importPrivateJwk(JSON.parse(readFileSync(join(homedir(), ".config/tempel/demo-issuer.jwk"), "utf8")));
const listNone = await signRevocationList(demoKey, { kid: demo.kid, seq: 1, issued_at: "2026-12-06T00:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [] });
const listC2 = await signRevocationList(demoKey, { kid: demo.kid, seq: 2, issued_at: "2026-12-06T01:00:00Z", next_update: "2027-01-31T00:00:00Z", revoked: [{ card_id: "c2a0000000000002", at: "2026-12-06T01:00:00Z", reason: "seller moved — card withdrawn" }] });
let currentList = listNone;

const cards = ["C1", "C2", "C3"].map((c) => JSON.parse(readFileSync(join(SITE, "judge/cards", `${c}.json`), "utf8")));

const browser = await chromium.launch();
const results = [];

async function session(name, turns) {
  const ctx = await browser.newContext({ serviceWorkers: "allow" });
  const page = await ctx.newPage();
  currentList = listNone;
  await page.exposeFunction("__revokeC2", () => { currentList = listC2; return true; });
  const routerCalls = [];
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") pageErrors.push(`console: ${m.text()}`); });
  // Revocation endpoint (not deployed yet): serve the real signed list.
  await ctx.route("https://tempel.edycu.dev/api/trust/revocations/**", (route) => route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(currentList) }));
  // Observe (never alter) every router call: record which tools the model was offered and called.
  page.on("request", (req) => {
    if (!req.url().startsWith(ROUTER) || req.method() !== "POST") return;
    try {
      const body = JSON.parse(req.postData() || "{}");
      const msgs = body.messages || [];
      let i = msgs.length - 1;
      const results = [];
      while (i >= 0 && msgs[i].role === "tool") { results.unshift(String(msgs[i].content).slice(0, 300)); i--; }
      const executed = i >= 0 && msgs[i].role === "assistant" ? (msgs[i].tool_calls || []).map((c) => ({ name: c.function?.name, args: String(c.function?.arguments || "").slice(0, 300) })) : [];
      routerCalls.push({ model: body.model, agent: /cashier/.test(String(msgs[0]?.content)) ? "kasir" : /market assistant/.test(String(msgs[0]?.content)) ? "pasar" : /stall agent/.test(String(msgs[0]?.content)) ? "lapak" : "?", tools_offered: (body.tools || []).map((t) => t.function?.name), executed_tool_calls: executed, tool_results: results });
    } catch {}
  });
  await page.goto(`${ORIGIN}/`);
  const out = await page.evaluate(async ({ key, router, model, cards, turns }) => {
    const { Engine } = await import("/runtime/engine.js");
    const { TraceBus } = await import("/runtime/trace.js");
    const { App } = await import("/js/app.js");
    const { ensureServiceWorker, wireEngine } = await import("/js/runtime-wiring.js");
    await App.ready;
    await ensureServiceWorker("/sw.js");
    const verdicts = [];
    for (const c of cards) verdicts.push((await App.page.loadCard({ text: c.kunci_url, bundle: c.b1 })).verdict.state);
    const trace = new TraceBus();
    const events = [];
    const origEmit = trace.emit?.bind(trace);
    if (origEmit) trace.emit = (ev) => { try { events.push({ kind: ev.kind || ev.type, name: ev.name || ev.tool || ev.agent || null }); } catch {} return origEmit(ev); };
    const engine = new Engine({ originUrl: `${location.origin}/`, trace, byokKey: key, routerOverride: router, modelOverride: model || undefined });
    const confirms = [];
    engine.onActionConfirm = async (items) => { confirms.push(items.map((i) => ({ action: i.action, arguments: i.arguments }))); return window.__confirm === true; };
    engine.onConsent = async (info) => { confirms.push([{ consent: info.peerOrigin, label: info.peerLabel, request: String(info.requestText || "").slice(0, 140) }]); return "allow"; };
    wireEngine(engine, App.page, { log: (e) => events.push(e) });
    await engine.loadTop();
    const transcript = [];
    for (const t of turns) {
      if (t.revokeC2) { await window.__revokeC2(); }
      window.__confirm = Boolean(t.confirm);
      const started = performance.now();
      let reply;
      try { const r = await engine.runTurn(t.text); reply = r.text; } catch (e) { reply = `ERROR: ${e.message || e}`; }
      transcript.push({ user: t.text, reply, ms: Math.round(performance.now() - started), confirms: confirms.splice(0), cards: App.page.cardsInHand().slots.map((s) => `${s.slot}:${s.state}`) });
    }
    return { verdicts, transcript, events: events.filter((e) => e.type || e.kind).slice(0, 200) };
  }, { key: KEY, router: ROUTER, model: MODEL, cards, turns }).catch((e) => ({ error: String(e) }));
  results.push({ name, routerCalls, pageErrors: pageErrors.slice(0, 10), ...out });
  await ctx.close();
}


await session("E1+E4 dinner for four with sate, then the sate stall is revoked before sending", [
  { text: "Makan malam buat 4 orang, ada sate-nya, di bawah Rp150.000, ambil jam 7 malam hari ini (2026-12-07) — dari kartu yang saya scan." },
  { text: "Oke, kirim pesanan satenya ke Pak Darto sekarang.", revokeC2: true, confirm: true },
]);
await session("E9 code-switched order", [
  { text: "pesan 2 nasi uduk, sambel pisah, ambil jam 7 malam tanggal 2026-12-07" },
]);

await browser.close();
server.close();

const stamp = new Date().toISOString();
const evidence = { ran_at: stamp, router: ROUTER, model_requested: MODEL || "(network default: alibaba/qwen3.8-flash)", runtime: "site/runtime (sponsor agentify-website @ ffae6f2, unmodified)", revocation_lists: "real ECDSA-signed demo-issuer lists, served by the test harness in place of the undeployed endpoint", results };
writeFileSync(join(ROOT, `evidence/otari-smoke${SUFFIX}.json`), `${JSON.stringify(evidence, null, 2)}\n`);
const lines = [`Otari smoke — ${stamp}`, `router ${ROUTER}`, `runtime: sponsor agentify-website @ ffae6f2 (unmodified)`, ""];
for (const r of results) {
  lines.push(`## ${r.name}`, `cards: ${(r.verdicts || []).join(", ")}`, `router calls: ${r.routerCalls.length}; models: ${[...new Set(r.routerCalls.map((c) => c.model))].join(", ")}`);
  for (const c of r.routerCalls) if (c.executed_tool_calls.length) lines.push(`  [${c.agent}] executed: ${c.executed_tool_calls.map((x) => `${x.name}(${x.args})`).join(", ").slice(0, 400)}`);
  for (const t of r.transcript || []) {
    lines.push(`> ${t.user}`, `  confirms/consents: ${JSON.stringify(t.confirms)}`, `  cards after: ${t.cards.join(" ")}`, `  reply (${t.ms} ms): ${String(t.reply).replace(/\n/g, " ").slice(0, 600)}`);
  }
  if (r.error) lines.push(`ERROR ${r.error}`);
  if (r.pageErrors?.length) lines.push(`page errors: ${r.pageErrors.join(" | ").slice(0, 400)}`);
  lines.push("");
}
writeFileSync(join(ROOT, `evidence/otari-smoke${SUFFIX}.txt`), `${lines.join("\n")}\n`);
console.log(lines.join("\n"));

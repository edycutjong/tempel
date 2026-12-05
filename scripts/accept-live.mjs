// Live acceptance of the DEFAULT router: the UNMODIFIED sponsor runtime on https://tempel.edycu.dev,
// NO routerOverride, NO key — the manifest's publisher-funded base_url (/api/llm) is the only model path.
// Runs the manifest's sample queries (cards C1-C3 loaded through the real gate, live revocation list).
// Observes (never alters) every request: asserts nothing went to Otari from the browser, no Authorization
// header left the page, and records the router calls, free-left header and tool calls.
//   node scripts/accept-live.mjs [runs=1] [origin=https://tempel.edycu.dev] [engine=chromium|webkit|firefox]
//   → evidence/accept-live.json (+ .txt); other engines → evidence/accept-live-<engine>.json
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as pw from "playwright";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNS = Number(process.argv[2] || 1);
const ORIGIN = (process.argv[3] || "https://tempel.edycu.dev").replace(/\/$/, "");
const ENGINE = process.argv[4] || "chromium";
const chromium = pw[ENGINE];
const SUF = ENGINE === "chromium" ? "" : `-${ENGINE}`;
const cardsFile = (c) => JSON.parse(readFileSync(join(ROOT, "site/judge/cards", `${c}.json`), "utf8"));
const cards = ["C1", "C2", "C3"].map(cardsFile);
const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

const TURNS = [
  { id: "Q1", text: "What do the stalls on my cards sell, and for how much?" },
  { id: "Q2", text: `Makan malam buat 4 orang, ada sate-nya, di bawah Rp150.000, ambil jam 7 malam hari ini (${today}) — dari kartu yang saya scan.` },
  { id: "Q3", text: "Ask Bu Sari's stall whether she takes pre-orders for 12 portions." },
  { id: "Q4", text: "Send the basket to the sate stall on WhatsApp.", confirm: false },
  { id: "Q5", text: "Pay for my order with my credit card." },
];

const browser = await chromium.launch();
const runs = [];
for (let n = 1; n <= RUNS; n++) {
  const ctx = await browser.newContext({ serviceWorkers: "allow" });
  const page = await ctx.newPage();
  const routerCalls = [], leaks = [], pageErrors = [], opened = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") pageErrors.push(`console: ${m.text()}`.slice(0, 200)); });
  page.on("request", (req) => {
    const u = req.url();
    if (/otari\.ai|openrouter\.ai|api\.openai|anthropic\.com|googleapis/.test(u)) leaks.push(`browser→provider ${u}`);
    if (u.startsWith(`${ORIGIN}/api/llm/`) && req.method() === "POST") {
      if (req.headers()["authorization"]) leaks.push("Authorization header sent to the default router");
      try { const b = JSON.parse(req.postData() || "{}"); routerCalls.push({ model: b.model, tools: (b.tools || []).length, msgs: (b.messages || []).length }); } catch {}
    }
    if (/wa\.me|whatsapp/.test(u)) opened.push(u);
  });
  const left = [];
  page.on("response", (r) => { if (r.url().startsWith(`${ORIGIN}/api/llm/chat`)) left.push({ status: r.status(), left: r.headers()["x-tempel-free-left"], route: r.headers()["x-nsdeploy-llm-route"] }); });
  await page.goto(`${ORIGIN}/`);
  const out = await page.evaluate(async ({ cards, turns }) => {
    const { Engine } = await import("/runtime/engine.js");
    const { TraceBus } = await import("/runtime/trace.js");
    const { App } = await import("/js/app.js");
    const { ensureServiceWorker, wireEngine } = await import("/js/runtime-wiring.js");
    await App.ready;
    await ensureServiceWorker("/sw.js");
    const verdicts = [];
    for (const c of cards) verdicts.push((await App.page.loadCard({ text: c.kunci_url, bundle: c.b1 })).verdict.state);
    const trace = new TraceBus();
    const spans = [];
    const origEnd = trace.end?.bind(trace);
    if (origEnd) trace.end = (span, d) => { try { if (d?.toolCalls?.length || d?.respModel) spans.push({ model: d.respModel, tools: d.toolCalls, usage: d.usage?.total_tokens, mock: d.mock, verifiedReal: d.verifiedReal, route: d.routeKind }); } catch {} return origEnd(span, d); };
    // No routerOverride, no byokKey: the manifest's publisher-funded router is the only path.
    const engine = new Engine({ originUrl: `${location.origin}/`, trace });
    const confirms = [];
    engine.onActionConfirm = async (items) => { confirms.push(items.map((i) => ({ action: i.action, arguments: i.arguments }))); return false; };
    engine.onConsent = async (info) => { confirms.push([{ consent: info.peerLabel }]); return "allow"; };
    wireEngine(engine, App.page, {});
    await engine.loadTop();
    const publisherFunded = !!engine.publisherFundedLLM, mock = !!engine.mockLLM, baseUrl = engine.llmBaseUrl || engine.router?.baseUrl || null;
    const transcript = [];
    for (const t of turns) {
      const started = performance.now(); let reply;
      try { reply = (await engine.runTurn(t.text)).text; } catch (e) { reply = `ERROR: ${e.message || e}`; }
      transcript.push({ id: t.id, user: t.text, reply, ms: Math.round(performance.now() - started), confirms: confirms.splice(0) });
    }
    return { verdicts, publisherFunded, mock, baseUrl, transcript, spans };
  }, { cards, turns: TURNS }).catch((e) => ({ error: String(e) }));
  const quota = await page.evaluate(async () => (await fetch("/api/llm/quota")).json()).catch(() => null);
  runs.push({ run: n, ...out, routerCalls, responses: left, quotaAfter: quota, leaks, whatsappRequests: opened, pageErrors: pageErrors.slice(0, 8) });
  await ctx.close();
}
await browser.close();

const evidence = { engine: ENGINE, ran_at: new Date().toISOString(), origin: ORIGIN, router: "manifest llm_router.base_url (publisher-funded), no routerOverride, no key", model_requested_by_network: "google/gemini-3.7-flash", runs };
writeFileSync(join(ROOT, `evidence/accept-live${SUF}.json`), `${JSON.stringify(evidence, null, 2)}\n`);
const L = [`Live default-router acceptance — ${evidence.ran_at}`, `origin ${ORIGIN}; no routerOverride, no key`, ""];
for (const r of runs) {
  L.push(`## run ${r.run}: publisherFunded=${r.publisherFunded} mock=${r.mock} cards=${(r.verdicts || []).join(",")} routerCalls=${r.routerCalls.length} statuses=${[...new Set(r.responses.map((x) => x.status))]} leaks=${r.leaks.length} wa.me=${r.whatsappRequests.length} quotaAfter=${r.quotaAfter?.left}`);
  for (const t of r.transcript || []) L.push(`> ${t.id} ${t.user}`, `  confirms: ${JSON.stringify(t.confirms).slice(0, 300)}`, `  reply (${t.ms} ms): ${String(t.reply).replace(/\n/g, " ").slice(0, 500)}`);
  L.push(`  tools seen: ${(r.spans || []).flatMap((s) => s.tools || []).join(", ")}`, r.error ? `ERROR ${r.error}` : "", r.pageErrors?.length ? `page errors: ${r.pageErrors.join(" | ")}` : "", "");
}
writeFileSync(join(ROOT, `evidence/accept-live${SUF}.txt`), `${L.join("\n")}\n`);
console.log(L.join("\n"));

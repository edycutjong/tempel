// Repeated eval: does ONE request (basket + a question only the stall's own agent can answer) finish in one turn?
// The UNMODIFIED sponsor runtime runs site/ from this checkout. The default router is answered by this script with
// the deployed proxy's own body rules (api/_caps.js checkBody) and the same upstream model, WITHOUT the daily visitor
// caps, so repeated runs do not spend visitors' free calls. Not a test of the live proxy. The key comes from
// ~/.config/otari/otari.env and is never written. Nothing is mocked: every model reply is real.
//   node scripts/eval-one-turn.mjs [runs=5] [label=current]   → evidence/eval-one-turn-<label>.json
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { checkBody, MAX_TOKENS } from "../api/_caps.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "site");
const RUNS = Number(process.argv[2] || 5);
const LABEL = (process.argv[3] || "current").replace(/[^a-z0-9-]/gi, "");
const env = Object.fromEntries(readFileSync(join(homedir(), ".config/otari/otari.env"), "utf8").split("\n").filter((l) => l.includes("=")).map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")]; }));
const UP = (env.OTARI_BASE_URL || "https://api.otari.ai/api/v1").replace(/\/$/, "");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer((req, res) => {
  let file = join(SITE, normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^\/+/, "") || "index.html");
  if (!file.startsWith(SITE)) return res.writeHead(403).end();
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "access-control-allow-origin": "*" });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(8197, "127.0.0.1", r));
const cards = ["C1", "C2", "C3"].map((c) => JSON.parse(readFileSync(join(SITE, "judge/cards", `${c}.json`), "utf8")));
const PROMPT = "Plan a basket: dinner for 4 tonight, nasi uduk, satay and drinks, under Rp150.000, pickup at 7 pm, only from the cards I scanned. Also ask the satay stall if the peanut sauce can come separately.";

const browser = await chromium.launch();
const rows = [];
for (let n = 1; n <= RUNS; n++) {
  const ctx = await browser.newContext({ serviceWorkers: "allow" });
  const page = await ctx.newPage();
  const calls = [];
  await ctx.route(/\/api\/llm\/chat\/completions$/, async (route) => {
    const chk = checkBody(route.request().postData() || "");
    if (!chk.ok) { calls.push({ refused: chk.status, text: chk.text }); return route.fulfill({ status: chk.status, body: chk.text }); }
    const sys = String(chk.body.messages?.[0]?.content || "");
    const r = await fetch(`${UP}/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.OTARI_API_KEY}` }, body: JSON.stringify(chk.body) }).catch((e) => ({ status: 599, text: async () => String(e.message), headers: new Map() }));
    const body = await r.text();
    const chunks = body.startsWith("{") ? [JSON.parse(body)] : body.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)));
    const ch = chunks.map((c) => c.choices?.[0]).filter(Boolean);
    const usage = chunks.map((c) => c.usage).filter(Boolean).pop() || null;
    calls.push({ agent: /cashier/.test(sys) ? "kasir" : /market assistant/.test(sys) ? "pasar" : "stall", status: r.status, max_tokens: chk.body.max_tokens ?? chk.body.max_completion_tokens ?? null, finish: ch.map((c) => c.finish_reason).filter(Boolean).pop() || null, text_chars: ch.map((c) => c.delta?.content || c.message?.content || "").join("").length, tools: ch.flatMap((c) => c.delta?.tool_calls || c.message?.tool_calls || []).map((t) => t.function?.name).filter(Boolean), completion_tokens: usage?.completion_tokens ?? null, reasoning_tokens: usage?.completion_tokens_details?.reasoning_tokens ?? null });
    await route.fulfill({ status: r.status, body, headers: { "content-type": r.headers.get("content-type") || "text/event-stream", "access-control-allow-origin": "*", "x-nsdeploy-llm-route": "publisher-funded" } });
  });
  await page.goto("http://localhost:8197/");
  const out = await page.evaluate(async ({ cards, prompt }) => {
    const { Engine } = await import("/runtime/engine.js");
    const { TraceBus } = await import("/runtime/trace.js");
    const { App } = await import("/js/app.js");
    const { ensureServiceWorker, wireEngine } = await import("/js/runtime-wiring.js");
    await App.ready;
    await ensureServiceWorker("/sw.js");
    const verdicts = [];
    for (const c of cards) verdicts.push((await App.page.loadCard({ text: c.kunci_url, bundle: c.b1 })).verdict.state);
    const engine = new Engine({ originUrl: `${location.origin}/`, trace: new TraceBus() });
    let consents = 0;
    engine.onActionConfirm = async () => false;
    engine.onConsent = async () => { consents++; return "allow"; };
    wireEngine(engine, App.page, {});
    await engine.loadTop();
    const t0 = performance.now();
    let reply; try { reply = (await engine.runTurn(prompt)).text; } catch (e) { reply = `ERROR: ${e.message || e}`; }
    return { verdicts, consents, reply, ms: Math.round(performance.now() - t0), basket: App.page.last?.basket || null };
  }, { cards, prompt: PROMPT }).catch((e) => ({ error: String(e) }));
  const total = out.basket?.grand_total_idr ?? out.basket?.total_idr ?? null;
  const k = { basket_ok: out.basket?.ok === true, stall_asked: calls.some((c) => c.agent === "stall" && c.status === 200), sauce_answered: /sauce|saus|bumbu/i.test(out.reply || ""), reply_nonempty: String(out.reply || "").trim().length > 40 && !/^ERROR/.test(out.reply) };
  rows.push({ run: n, pass: Object.values(k).every(Boolean), ...k, total_idr: total, consents: out.consents, ms: out.ms, model_calls: calls.length, cut_off_calls: calls.filter((c) => c.finish === "length").length, calls, reply: String(out.reply || "").slice(0, 700), error: out.error || null });
  const r = rows.at(-1);
  console.log(`run ${n}: ${r.pass ? "PASS" : "FAIL"} ${JSON.stringify(k)} calls=${r.model_calls} cut_off=${r.cut_off_calls} ${r.ms}ms`);
  await ctx.close();
}
await browser.close(); server.close();
const out = { ran_at: new Date().toISOString(), label: LABEL, how: "real runtime and model; local copy of the proxy's body rules, no visitor caps; not the live proxy", max_tokens_rule: MAX_TOKENS, prompt: PROMPT, runs: rows.length, passed: rows.filter((r) => r.pass).length, runs_with_a_cut_off_call: rows.filter((r) => r.cut_off_calls).length, rows };
writeFileSync(join(ROOT, `evidence/eval-one-turn-${LABEL}.json`), `${JSON.stringify(out, null, 1)}\n`);
console.log(`${out.passed}/${out.runs} passed`);

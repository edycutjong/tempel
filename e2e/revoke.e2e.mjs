// LIVE mid-session revoke (A9) on https://tempel.edycu.dev, with the REAL demo issuer list in
// Vercel Edge Config served by /api/trust/revocations/<kid>. Runs on the builder's Mac only: it
// signs with ~/.config/tempel/demo-issuer.jwk (via scripts/revoke-demo.mjs).
//
// Card: "Spike Card (DEMO, e2e only)" c9e2e00000000001 — never in the judge deck, so revoking it
// touches no demo card. The model is SCRIPTED (Playwright fulfils the Otari URL; no request
// reaches Otari). Asserts:
//   1 turn 1: the card verifies with a FRESH list from the live endpoint; lapak_1 is bound and answers
//   2 the issuer publishes a list revoking it (Edge Config, no redeploy); propagation time measured
//   3 refresh() → DICABUT; the slot is dropped from the runtime (link, compiled peer, stored key)
//   4 turn 2: the model calls lapak_1 again → refused (resolver returns no link), SW answers 410 for
//     the card's files, and the conversation from turn 1 is still there
//   node e2e/revoke.e2e.mjs → evidence/revoke-live.json
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { importPrivateJwk, issueCard, fromB64, CAPS } from "../packages/paper-peer/src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "https://tempel.edycu.dev";
const ROUTER = "https://api.otari.ai/api/v1";
const SPIKE_ID = "c9e2e00000000001";
const trust = JSON.parse(readFileSync(join(ROOT, "site/trust/issuers.json"), "utf8"));
const demo = trust.issuers.find((i) => i.name.startsWith("Tempel Demo Issuer"));
const now = Math.floor(Date.now() / 1000);
const card = await issueCard({
  privateKey: await importPrivateJwk(JSON.parse(readFileSync(join(homedir(), ".config/tempel/demo-issuer.jwk"), "utf8"))),
  spki: fromB64(demo.spki_b64),
  bundle: { t: 1, n: "Spike Card (DEMO, e2e only)", o: [0, 1439, 0], w: "628000000009", cur: "IDR", m: [["x1", "Uji coba", 1000]] },
  caps: CAPS.offer | CAPS.hours | CAPS.order_wa, iat: now - 3600, exp: now + 30 * 86400, cardId: SPIKE_ID, mirrorIndex: 3,
});
const publish = (...a) => execFileSync(process.execPath, [join(ROOT, "scripts/revoke-demo.mjs"), "--issuer", "demo", ...a], { encoding: "utf8" }).trim();
const listSeq = async () => (await (await fetch(`${BASE}/api/trust/revocations/${demo.kid}`, { cache: "no-store" })).json()).seq;
const listHas = async (id) => (await (await fetch(`${BASE}/api/trust/revocations/${demo.kid}`, { cache: "no-store" })).json()).revoked.some((r) => r.card_id === id);

// Start clean: the spike card is not revoked.
if (await listHas(SPIKE_ID)) { console.log(publish("--unrevoke", SPIKE_ID)); while (await listHas(SPIKE_ID)) await new Promise((r) => setTimeout(r, 500)); }

const sse = (o) => `data: ${JSON.stringify(o)}\n\n`;
function scripted(body) {
  const msgs = body.messages || [];
  const last = msgs.at(-1);
  if (/stall agent/.test(String(msgs[0]?.content))) return `${sse({ choices: [{ delta: { content: "LAPAK: Uji coba Rp1000" }, finish_reason: "stop" }] })}data: [DONE]\n\n`;
  if (last?.role === "user") return `${sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${msgs.length}`, type: "function", function: { name: "lapak_1", arguments: JSON.stringify({ request: "Apa menunya?" }) } }] }, finish_reason: "tool_calls" }] })}data: [DONE]\n\n`;
  return `${sse({ choices: [{ delta: { content: `PASAR: ${String(last?.content).slice(0, 160)}` }, finish_reason: "stop" }] })}data: [DONE]\n\n`;
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ serviceWorkers: "allow" });
const kartu = [];
ctx.on("response", (r) => { if (/kartu-3\.edycu\.dev\/c\/c9e2e/.test(r.url())) kartu.push({ url: r.url(), status: r.status(), fromSW: r.fromServiceWorker() }); });
await ctx.route(`${ROUTER}/chat/completions`, (route) => route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: scripted(JSON.parse(route.request().postData() || "{}")) }));
const page = await ctx.newPage();
await page.goto(`${BASE}/`);
await page.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 30000 });

const turn1 = await page.evaluate(async ({ card, router }) => {
  const { Engine } = await import("/runtime/engine.js");
  const { TraceBus } = await import("/runtime/trace.js");
  const { App } = await import("/js/app.js");
  const { wireEngine } = await import("/js/runtime-wiring.js");
  await App.ready;
  const loaded = await App.page.loadCard({ text: card.t1, bundle: card.b1 });
  const engine = new Engine({ originUrl: `${location.origin}/`, trace: new TraceBus(), byokKey: "scripted-not-a-key", routerOverride: router, modelOverride: "scripted/model" });
  engine.onConsent = async () => "allow";
  window.__log = [];
  window.__wiring = wireEngine(engine, App.page, { log: (e) => window.__log.push(e) });
  window.__engine = engine;
  await engine.loadTop();
  const r = await engine.runTurn("Apa menu di kartu slot 1?");
  return { state: loaded.verdict.state, revocation: loaded.verdict.revocation?.status, seq: loaded.verdict.revocation?.seq, reply: r.text, history: engine.history.length, bound: [...window.__wiring.bound.keys()] };
}, { card: { t1: card.t1, b1: card.b1 }, router: ROUTER });
const kartuTurn1 = kartu.splice(0);

// The issuer revokes (signs on this Mac, writes Edge Config). Measure until the live endpoint serves it.
const seqBefore = await listSeq();
const t0 = Date.now();
const published = publish("--revoke", SPIKE_ID, "e2e: seller moved — card withdrawn");
while (!(await listHas(SPIKE_ID))) { if (Date.now() - t0 > 60000) throw new Error("revocation not visible within 60 s"); await new Promise((r) => setTimeout(r, 250)); }
const propagationMs = Date.now() - t0;

const turn2 = await page.evaluate(async ({ card }) => {
  const { App } = await import("/js/app.js");
  const changed = await App.page.refresh();
  await new Promise((r) => setTimeout(r, 300)); // onChange → dropSlot (async)
  const swStatus = await fetch(`https://kartu-3.edycu.dev/c/${card}/agent-manifest.json`).then((r) => r.status, (e) => String(e));
  const stored = Object.keys(localStorage).filter((k) => k.startsWith("nsdeploy-link-v1::"));
  const engine = window.__engine;
  const before = engine.history.length;
  const r = await engine.runTurn("Tanya lagi ke kartu slot 1, apa menunya?");
  return { changed, slot: App.page.cardsInHand().slots[0], swStatus, stored, reply: r.text, historyBefore: before, historyAfter: engine.history.length, log: window.__log, linkNow: engine.top.network.getLink("lapak_1") ?? null };
}, { card: SPIKE_ID });
const kartuTurn2 = kartu.splice(0);
await browser.close();

const checks = [];
const check = (id, fn) => { try { fn(); checks.push({ id, ok: true }); } catch (e) { checks.push({ id, ok: false, detail: e.message.slice(0, 300) }); } };
check("1 verified with a fresh list from the live endpoint", () => { assert.equal(turn1.state, "verified"); assert.equal(turn1.revocation, "fresh"); });
check("1 lapak_1 bound and answered", () => { assert.deepEqual(turn1.bound, [1]); assert.match(turn1.reply, /PASAR: .*LAPAK: Uji coba/); });
check("1 peer files served by the SW pin only", () => assert.ok(kartuTurn1.length > 0 && kartuTurn1.every((r) => r.fromSW && r.status === 200)));
check("2 list published (seq up) and visible on the live endpoint", () => assert.ok(propagationMs < 60000));
check("3 refresh → revoked with the issuer's reason", () => { assert.deepEqual(turn2.changed, [{ slot: 1, from: "verified", to: "revoked", reason: "e2e: seller moved — card withdrawn" }]); assert.match(turn2.slot.reason, /seller moved/); });
check("3 slot dropped: link unbound, stored key purged, SW 410", () => { assert.equal(turn2.linkNow, null); assert.deepEqual(turn2.stored, []); assert.equal(turn2.swStatus, 410); assert.ok(turn2.log.some((e) => e.type === "slot_dropped")); });
check("4 lapak_1 called again → refused (no link), no 200 for the card's files", () => { assert.doesNotMatch(turn2.reply, /LAPAK: Uji coba/); assert.ok(kartuTurn2.every((r) => r.status !== 200)); assert.ok(turn2.log.filter((e) => e.type === "link_required").length >= 2); });
check("4 conversation from turn 1 kept", () => assert.ok(turn2.historyBefore >= 2 && turn2.historyAfter > turn2.historyBefore));

const evidence = { ran_at: new Date().toISOString(), base: BASE, issuer_kid: demo.kid, spike_card: SPIKE_ID, model: "scripted via Playwright route at the Otari URL (no request reached Otari)", seq_before: seqBefore, published, propagation_ms: propagationMs, checks, turn1, turn2, kartuTurn1, kartuTurn2 };
writeFileSync(join(ROOT, "evidence/revoke-live.json"), `${JSON.stringify(evidence, null, 2)}\n`);
for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.id}${c.detail ? `  — ${c.detail}` : ""}`);
console.log(`propagation (publish → live endpoint serves it): ${propagationMs} ms`);
process.exitCode = checks.every((c) => c.ok) ? 0 : 1;

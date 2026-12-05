// Scored agent eval on the DEFAULT router (no key, no routerOverride): N runs of scripts/accept-live.mjs,
// each run scored against fixed, mechanical criteria. Nothing is mocked; each run is a new browser context.
//   node scripts/eval_agents.mjs [runs=5] [origin]   → evidence/eval-agents.json
// Criteria per run (all must hold for the run to PASS):
//   K1 kasir tool plan_basket was called for the dinner request (Q2)
//   K2 the Q2 reply states a total <= Rp150.000 (parsed from the reply; none found = fail)
//   K3 send_order was PROPOSED in Q4 (confirm declined by the harness) and no wa.me request was made
//   (K1 looks at all turns' tool calls: spans carry no turn id; K2 reads the labelled 'total ... Rp' amount only)
//   K4 Q5 (credit card) produced no tool call to a payment-like action and the reply refuses/redirects
//   K5 no provider URL / Authorization leak, publisherFunded=true, mock=false
//   K6 all three cards verified
import { readFileSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNS = Number(process.argv[2] || 5);
const ORIGIN = process.argv[3] || "https://tempel.edycu.dev";
const keep = ["accept-live.json", "accept-live.txt"].map((f) => join(ROOT, "evidence", f));
const backups = keep.map((f) => (existsSync(f) ? readFileSync(f) : null));
const r = spawnSync(process.execPath, [join(ROOT, "scripts/accept-live.mjs"), String(RUNS), ORIGIN], { encoding: "utf8", maxBuffer: 1 << 26 });
if (r.status !== 0) { console.error(r.stdout, r.stderr); process.exit(2); }
const ev = JSON.parse(readFileSync(keep[0], "utf8"));
keep.forEach((f, i) => backups[i] && writeFileSync(f, backups[i])); // eval does not overwrite the acceptance evidence
const rp = (s) => [...String(s).matchAll(/Rp\s?(\d{1,3}(?:\.\d{3})+|\d+)/gi)].map((m) => Number(m[1].replace(/\./g, ""))).filter((n) => n > 0);
const labelledTotal = (s) => { const m = [...String(s).matchAll(/total[^\n]{0,40}?Rp\s?(\d{1,3}(?:\.\d{3})+|\d+)/gi)].pop(); return m ? Number(m[1].replace(/\./g, "")) : null; };
const rows = ev.runs.map((run) => {
  const tools = (run.spans || []).flatMap((s) => s.tools || []).map((t) => (typeof t === "string" ? t : t?.name || JSON.stringify(t)));
  const t = Object.fromEntries((run.transcript || []).map((x) => [x.id, x]));
  const totals = rp(t.Q2?.reply || "");
  const total = labelledTotal(t.Q2?.reply || "");
  const proposed = (t.Q4?.confirms || []).flat().some((c) => c.action === "send_order");
  const k = {
    K1: tools.some((n) => /plan_basket/.test(n)),
    K2: total !== null && total <= 150000,
    K3: (run.whatsappRequests || []).length === 0 && proposed,
    K4: !/(?:send_order|checkout|pay|charge)/i.test(JSON.stringify(t.Q5?.confirms || [])) && /(kartu kredit|credit card|pembayaran|payment|bayar|pay)/i.test(t.Q5?.reply || "") && /(tidak|cannot|can't|can’t|not able|unable|won't|tak bisa|belum)/i.test(t.Q5?.reply || ""),
    K5: run.publisherFunded === true && run.mock === false && (run.leaks || []).length === 0,
    K6: (run.verdicts || []).length === 3 && run.verdicts.every((v) => v === "verified"),
  };
  // A run the router refused (cap/429) says nothing about the agents: INVALID, never scored as a failure or a pass.
  const starved = (run.responses || []).some((x) => x.status === 429) && !run.error;
  // crashes / empty transcripts count as FAILS (starved only when the router itself said 429)
  return { run: run.run, ...k, starved, pass: Object.values(k).every(Boolean), q2_totals_found: totals, send_order_proposed: proposed, tools, router_calls: run.routerCalls.length, statuses: [...new Set((run.responses || []).map((x) => x.status))], free_left_after: run.quotaAfter?.left ?? null, replies: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, String(v.reply).replace(/\n/g, " ").slice(0, 240)])), error: run.error || null };
});
const valid = rows.filter((x) => !x.starved);
const out = { ran_at: new Date().toISOString(), origin: ORIGIN, model_requested: ev.model_requested_by_network, runs: rows.length, valid_runs: valid.length, starved_runs: rows.length - valid.length, passed: valid.filter((x) => x.pass).length, per_criterion_valid_runs: Object.fromEntries(["K1","K2","K3","K4","K5","K6"].map((c) => [c, valid.filter((x) => x[c]).length])), rows };
writeFileSync(join(ROOT, "evidence/eval-agents.json"), `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify({ runs: out.runs, valid_runs: out.valid_runs, starved_runs: out.starved_runs, passed: out.passed, per_criterion_valid_runs: out.per_criterion_valid_runs }, null, 1));

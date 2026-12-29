// Spend caps for the publisher-funded default router (api/llm). Pure functions + an injected counter
// store, so the numbers are unit-tested without a network. The real store is Vercel Runtime Cache
// (per-region, TTL'd, NOT atomic: get → compare → set). Requests inside one warm instance are serialised by a
// local reservation; across instances or regions a parallel burst can all read the same count, so overshoot
// there is bounded only by burst size (tested), and a live sequential probe admitted 62
// calls against a cap of 60 (evidence/router-cap-probe.json). The counters are a courtesy fence against
// accidents, NOT a spend guarantee: the only hard ceiling is the Otari key's own spend limit, which lives in
// the Otari dashboard, outside this repo. CORS pinning on the route is not spend protection either (curl
// ignores CORS); the per-IP cap trusts x-vercel-forwarded-for, which Vercel sets itself. BYOK requests never
// reach this code.
import { createHmac, createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const MODELS = ["google/gemini-3.7-flash"]; // allow-list; first = default
// Reply limit per call. It also counts the model's hidden reasoning: at 800, 3 of 6 measured runs spent it all on
// reasoning and came back blank (evidence/eval-one-turn-before.json).
export const MAX_TOKENS = 3000;
export const MAX_BODY = 64 * 1024;
export const MAX_TOOLS = 12;
export const MAX_MESSAGES = 80;

// Numbers chosen from the build: the hero query (3 stalls + basket + send) costs ~8-14 model calls,
// so 60 calls/day ≈ 4-6 full tries per visitor; ~40 visitors/day fit the global ceiling.
export const LIMITS = { session: 60, ip: 150, global: 2400, judgeGlobal: 4000 };
export const JUDGING_FROM = "2027-01-11"; // from here the ceiling is the larger judging one (reserved budget)
const DAY = 24 * 3600;

const b64u = (b) => Buffer.from(b).toString("base64url");

export function signSession(secret, id) {
  return `${id}.${b64u(createHmac("sha256", secret).update(id).digest().subarray(0, 16))}`;
}
export function readSession(secret, cookieHeader) {
  const m = /(?:^|;\s*)tp_s=([A-Za-z0-9_-]{16,32})\.([A-Za-z0-9_-]{16,32})/.exec(cookieHeader || "");
  if (!m) return null;
  const want = signSession(secret, m[1]).split(".")[1];
  const a = Buffer.from(want), b = Buffer.from(m[2]);
  return a.length === b.length && timingSafeEqual(a, b) ? m[1] : null;
}
export const newSessionId = () => b64u(randomBytes(12));
export const hashIp = (secret, ip) => createHash("sha256").update(`${secret}|${ip}`).digest("base64url").slice(0, 16);

export function clientIp(headers) {
  const v = headers["x-vercel-forwarded-for"] || headers["x-real-ip"] || String(headers["x-forwarded-for"] || "").split(",")[0] || "";
  return String(v).trim() || "unknown";
}

export const dayKey = (now) => new Date(now).toISOString().slice(0, 10);
export const inJudging = (now) => dayKey(now) >= JUDGING_FROM;

// store: { get(key) -> number|null, set(key, n, ttlSeconds) }. Returns { ok, reason, left } and records
// the spend only when allowed (all four counters move together, so a refusal costs nothing).
export async function admit(store, { sessionId, ipHash, now = Date.now(), limits = LIMITS }) {
  const d = dayKey(now);
  const globalLimit = inJudging(now) ? limits.judgeGlobal : limits.global;
  const keys = { session: `s:${sessionId}:${d}`, ip: `i:${ipHash}:${d}`, global: `g:${d}` };
  const cap = { session: limits.session, ip: limits.ip, global: globalLimit };
  // Within ONE warm instance, concurrent requests are serialised by reserving synchronously in a local
  // counter before any await (JS is single-threaded between awaits). Across instances/regions only the
  // eventually-consistent store is shared, so that part stays best-effort (see the header comment).
  const local = (store.__local ||= new Map());
  const before = {};
  for (const [name, k] of Object.entries(keys)) { before[name] = local.get(k) || 0; local.set(k, before[name] + 1); }
  const release = () => { for (const k of Object.values(keys)) local.set(k, Math.max(0, (local.get(k) || 1) - 1)); };
  try {
    const cur = {};
    for (const [name, k] of Object.entries(keys)) cur[name] = Math.max(Number((await store.get(k)) || 0), before[name]);
    for (const name of ["global", "ip", "session"]) {
      if (cur[name] >= cap[name]) { release(); return { ok: false, reason: name, left: 0 }; }
    }
    for (const [name, k] of Object.entries(keys)) await store.set(k, cur[name] + 1, DAY + 3600);
    const left = Math.max(0, Math.min(cap.session - cur.session - 1, cap.ip - cur.ip - 1, cap.global - cur.global - 1));
    return { ok: true, left };
  } catch (e) { release(); throw e; }
}

export async function remaining(store, { sessionId, ipHash, now = Date.now(), limits = LIMITS }) {
  const d = dayKey(now);
  const g = Number((await store.get(`g:${d}`)) || 0), i = Number((await store.get(`i:${ipHash}:${d}`)) || 0), s = Number((await store.get(`s:${sessionId}:${d}`)) || 0);
  return Math.max(0, Math.min(limits.session - s, limits.ip - i, (inJudging(now) ? limits.judgeGlobal : limits.global) - g));
}

export const REFUSALS = {
  off: "Tempel's free assistant is switched off right now. Add your own key (Otari, OpenRouter, Google, OpenAI, Anthropic or Groq) in ⚙ AI model settings to keep chatting. Checking cards works without any key.",
  session: "Today's free assistant budget is used up on this device. Connect your own Otari or OpenRouter key in ⚙ AI model settings to continue — scanning and verifying cards keep working with no key.",
  ip: "Today's free assistant budget is used up for your network. Connect your own Otari or OpenRouter key in ⚙ AI model settings to continue — scanning and verifying cards keep working with no key.",
  global: "Today's free assistant budget is used up. Connect your own Otari or OpenRouter key in ⚙ AI model settings to continue — scanning and verifying cards keep working with no key.",
};

// Returns { ok:true, body } with a whitelisted, clamped request body, or { ok:false, status, text }.
export function checkBody(raw, { models = MODELS } = {}) {
  if (!raw || raw.length > MAX_BODY) return { ok: false, status: 413, text: `Request too large (limit ${MAX_BODY / 1024} KB).` };
  let j;
  try { j = JSON.parse(raw); } catch { return { ok: false, status: 400, text: "Request body is not JSON." }; }
  if (!j || typeof j !== "object" || !Array.isArray(j.messages) || !j.messages.length) return { ok: false, status: 400, text: "messages[] is required." };
  if (j.messages.some((m) => !m || typeof m !== "object" || !["system", "user", "assistant", "tool"].includes(m.role))) return { ok: false, status: 400, text: "Each message needs a role: system, user, assistant or tool." };
  if (j.messages.length > MAX_MESSAGES) return { ok: false, status: 413, text: `Too many messages (limit ${MAX_MESSAGES}).` };
  if (j.tools != null && (!Array.isArray(j.tools) || j.tools.length > MAX_TOOLS)) return { ok: false, status: 413, text: `Too many tools (limit ${MAX_TOOLS}).` };
  const model = models.includes(j.model) ? j.model : models[0];
  const out = { model, messages: j.messages, stream: true, max_tokens: Math.min(MAX_TOKENS, Math.max(1, Number(j.max_tokens) || MAX_TOKENS)) };
  if (j.tools?.length) { out.tools = j.tools; out.tool_choice = j.tool_choice === "none" ? "none" : "auto"; }
  if (typeof j.temperature === "number") out.temperature = Math.min(1.5, Math.max(0, j.temperature));
  return { ok: true, body: out, coerced: model !== j.model };
}

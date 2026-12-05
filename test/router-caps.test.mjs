import test from "node:test";
import assert from "node:assert/strict";
import { admit, remaining, checkBody, signSession, readSession, newSessionId, hashIp, clientIp, LIMITS, MODELS, MAX_TOKENS, MAX_BODY, MAX_TOOLS, JUDGING_FROM } from "../api/_caps.js";

const mem = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, set: async (k, n) => { m.set(k, n); }, m }; };
const T = Date.parse("2026-12-10T10:00:00Z");

test("session cookie: signed, tamper and forgery refused", () => {
  const id = newSessionId(), c = `tp_s=${signSession("sek", id)}`;
  assert.equal(readSession("sek", c), id);
  assert.equal(readSession("other", c), null);
  assert.equal(readSession("sek", c.replace(/.$/, (x) => (x === "A" ? "B" : "A"))), null);
  assert.equal(readSession("sek", "tp_s=abc.def"), null);
  assert.equal(readSession("sek", ""), null);
});

test("per-session cap: allows exactly LIMITS.session then refuses with the session reason; left counts down", async () => {
  const s = mem(); let last;
  for (let i = 0; i < LIMITS.session; i++) { last = await admit(s, { sessionId: "a", ipHash: "h" + i, now: T }); assert.ok(last.ok, `call ${i}`); }
  assert.equal(last.left, 0);
  const r = await admit(s, { sessionId: "a", ipHash: "hz", now: T });
  assert.deepEqual([r.ok, r.reason], [false, "session"]);
  assert.ok((await admit(s, { sessionId: "b", ipHash: "hq", now: T })).ok, "another device still allowed");
});

test("per-IP ceiling holds across new sessions (cookie clearing does not reset it)", async () => {
  const s = mem();
  for (let i = 0; i < LIMITS.ip; i++) assert.ok((await admit(s, { sessionId: "s" + i, ipHash: "same", now: T })).ok);
  const r = await admit(s, { sessionId: "fresh", ipHash: "same", now: T });
  assert.deepEqual([r.ok, r.reason], [false, "ip"]);
});

test("global ceiling, and a refusal costs nothing", async () => {
  const s = mem(), lim = { ...LIMITS, global: 3 };
  for (let i = 0; i < 3; i++) assert.ok((await admit(s, { sessionId: "s" + i, ipHash: "i" + i, now: T, limits: lim })).ok);
  const before = JSON.stringify([...s.m]);
  const r = await admit(s, { sessionId: "x", ipHash: "y", now: T, limits: lim });
  assert.deepEqual([r.ok, r.reason], [false, "global"]);
  assert.equal(JSON.stringify([...s.m]), before);
});

test("counters are per UTC day; judging window uses the larger reserved ceiling", async () => {
  const s = mem(), lim = { ...LIMITS, global: 1, judgeGlobal: 3 };
  assert.ok((await admit(s, { sessionId: "a", ipHash: "i", now: T, limits: lim })).ok);
  assert.equal((await admit(s, { sessionId: "b", ipHash: "j", now: T, limits: lim })).ok, false);
  assert.ok((await admit(s, { sessionId: "b", ipHash: "j", now: T + 86400e3, limits: lim })).ok, "next day resets");
  const J = Date.parse(`${JUDGING_FROM}T05:00:00Z`);
  for (let i = 0; i < 3; i++) assert.ok((await admit(s, { sessionId: "j" + i, ipHash: "k" + i, now: J, limits: lim })).ok);
  assert.equal((await admit(s, { sessionId: "j9", ipHash: "k9", now: J, limits: lim })).ok, false);
});

test("remaining() matches what admit() leaves", async () => {
  const s = mem(); const c = { sessionId: "a", ipHash: "i", now: T };
  assert.equal(await remaining(s, c), LIMITS.session);
  const a = await admit(s, c);
  assert.equal(await remaining(s, c), a.left);
});

test("checkBody: whitelists fields, clamps max_tokens, forces stream, coerces non-allow-listed models", () => {
  const ok = checkBody(JSON.stringify({ model: "evil/model", messages: [{ role: "user", content: "hi" }], max_tokens: 99999, stream: false, user: "x", logit_bias: {}, tools: [{ type: "function", function: { name: "a" } }], temperature: 9 }));
  assert.ok(ok.ok); assert.equal(ok.body.model, MODELS[0]); assert.equal(ok.coerced, true);
  assert.equal(ok.body.max_tokens, MAX_TOKENS); assert.equal(ok.body.stream, true); assert.equal(ok.body.temperature, 1.5);
  assert.deepEqual(Object.keys(ok.body).sort(), ["max_tokens", "messages", "model", "stream", "temperature", "tool_choice", "tools"]);
});

test("checkBody: size, JSON, messages and tool-count limits", () => {
  const msg = [{ role: "user", content: "x" }];
  assert.equal(checkBody("x".repeat(MAX_BODY + 1)).status, 413);
  assert.equal(checkBody("{nope").status, 400);
  assert.equal(checkBody(JSON.stringify({ messages: [] })).status, 400);
  assert.equal(checkBody(JSON.stringify({ messages: msg, tools: Array(MAX_TOOLS + 1).fill({}) })).status, 413);
  assert.equal(checkBody(JSON.stringify({ messages: Array(81).fill(msg[0]) })).status, 413);
  assert.ok(checkBody(JSON.stringify({ messages: msg, tools: Array(MAX_TOOLS).fill({}) })).ok);
  assert.equal(checkBody("").status, 413);
});

test("ip helpers: hash is keyed, forwarded header precedence", () => {
  assert.notEqual(hashIp("a", "1.2.3.4"), hashIp("b", "1.2.3.4"));
  assert.equal(clientIp({ "x-forwarded-for": "9.9.9.9, 1.1.1.1" }), "9.9.9.9");
  assert.equal(clientIp({ "x-vercel-forwarded-for": "5.5.5.5", "x-forwarded-for": "9.9.9.9" }), "5.5.5.5");
});

test("checkBody: unknown or missing roles are refused", () => {
  assert.equal(checkBody(JSON.stringify({ messages: [{ role: "root", content: "x" }] })).status, 400);
  assert.equal(checkBody(JSON.stringify({ messages: [{ content: "x" }] })).status, 400);
  assert.equal(checkBody(JSON.stringify({ messages: [null] })).status, 400);
  assert.ok(checkBody(JSON.stringify({ messages: [{ role: "system", content: "s" }, { role: "user", content: "u" }, { role: "assistant", content: "a" }, { role: "tool", content: "t" }] })).ok);
});

test("parallel burst inside one instance is serialised: exactly the cap is admitted", async () => {
  const m = new Map();
  const slow = { get: async (k) => { await new Promise((r) => setTimeout(r, 5)); return m.get(k) ?? null; }, set: async (k, n) => { await new Promise((r) => setTimeout(r, 5)); m.set(k, n); } };
  const lim = { ...LIMITS, session: 5 };
  const rs = await Promise.all(Array.from({ length: 20 }, () => admit(slow, { sessionId: "p", ipHash: "q", now: T, limits: lim })));
  assert.equal(rs.filter((r) => r.ok).length, 5);
  assert.equal(rs.filter((r) => !r.ok && r.reason === "session").length, 15);
});

test("parallel burst ACROSS instances (separate local reservations, shared slow store) overshoots: the documented limit", async () => {
  const m = new Map();
  const mk = () => ({ get: async (k) => { await new Promise((r) => setTimeout(r, 5)); return m.get(k) ?? null; }, set: async (k, n) => { await new Promise((r) => setTimeout(r, 5)); m.set(k, n); } });
  const lim = { ...LIMITS, session: 5 };
  const rs = await Promise.all(Array.from({ length: 20 }, () => admit(mk(), { sessionId: "p", ipHash: "q", now: T, limits: lim })));
  assert.ok(rs.filter((r) => r.ok).length > 5, "separate instances do not see each other until the store converges");
});

// Publisher-funded default router (agent-manifest.json llm_router.publisher_funded). The browser never
// holds the key: it calls /api/llm/chat/completions with no Authorization header and this function adds
// the Otari key server-side after the caps in api/_caps.js. Message bodies are never logged.
//   POST /api/llm/chat/completions  capped, streamed pass-through to Otari
//   GET  /api/llm/models            the allow-list only
//   GET  /api/llm/quota             { left } for this device + network (the desk shows "free requests left")
import { getCache } from "@vercel/functions";
import { MODELS, LIMITS, REFUSALS, admit, remaining, checkBody, readSession, signSession, newSessionId, hashIp, clientIp } from "../_caps.js";

// One wrapper per warm instance, so the in-instance reservation map in admit() persists across requests.
let shared = null;
const store = () => {
  if (shared) return shared;
  const c = getCache({ namespace: "tempel-llm" });
  shared = { get: (k) => c.get(k), set: (k, n, ttl) => c.set(k, n, { ttl, name: "" }) };
  return shared;
};

function text(res, status, body, extra = {}) {
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  return res.status(status).send(body);
}

async function readRaw(req) {
  if (typeof req.body === "string") return req.body;
  if (req.body && typeof req.body === "object") return JSON.stringify(req.body);
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 70 * 1024) break; chunks.push(c); }
  return Buffer.concat(chunks).toString("utf8");
}

export default async function handler(req, res) {
  // Browsers only: other origins cannot read the reply. This is NOT spend protection (curl ignores CORS);
  // the caps in api/_caps.js and the Otari key's own limit are.
  res.setHeader("Access-Control-Allow-Origin", "https://tempel.edycu.dev");
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Expose-Headers", "X-Tempel-Free-Left");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method === "OPTIONS") { res.setHeader("Access-Control-Allow-Methods", "GET, POST"); res.setHeader("Access-Control-Allow-Headers", "Content-Type"); return res.status(204).end(); }

  // The rewrite in vercel.json maps /api/llm/<x> to /api/llm?path=<x> (nested catch-all filenames did not route).
  const path = String([].concat(req.query.path || [])[0] || "").replace(/^\/+|\/+$/g, "");
  const secret = process.env.SESSION_SECRET || "";
  const key = process.env.OTARI_API_KEY || "";
  if (process.env.ROUTER_OFF === "1") return text(res, 503, REFUSALS.off);
  if (!secret || !key) return text(res, 503, REFUSALS.off);

  if (path === "models" && req.method === "GET") return res.status(200).json({ object: "list", data: MODELS.map((id) => ({ id, object: "model" })) });

  let sid = readSession(secret, req.headers.cookie);
  const fresh = !sid;
  if (fresh) sid = newSessionId();
  if (fresh) res.setHeader("Set-Cookie", `tp_s=${signSession(secret, sid)}; Path=/api/llm; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax`);
  const ipHash = hashIp(secret, clientIp(req.headers));
  const ctx = { sessionId: sid, ipHash };

  if (path === "quota" && req.method === "GET") {
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ left: await remaining(store(), ctx), perDevice: LIMITS.session });
  }
  if (path !== "chat/completions" || req.method !== "POST") return text(res, 404, "Not found.");

  const raw = await readRaw(req);
  const chk = checkBody(raw);
  if (!chk.ok) return text(res, chk.status, chk.text);

  const a = await admit(store(), ctx);
  if (!a.ok) return text(res, 429, REFUSALS[a.reason] || REFUSALS.global, { "X-Tempel-Free-Left": "0" });

  const base = (process.env.OTARI_BASE_URL || "https://api.otari.ai/api/v1").replace(/\/$/, "");
  const ac = new AbortController();
  req.on?.("close", () => ac.abort());
  let up;
  try {
    up = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify(chk.body),
      signal: ac.signal,
    });
  } catch {
    return text(res, 502, "The free assistant could not reach its model provider. Try again, or add your own key in ⚙ AI model settings.", { "X-Tempel-Free-Left": String(a.left) });
  }
  if (!up.ok) {
    await up.text().catch(() => "");
    return text(res, up.status >= 500 || up.status === 429 ? 502 : 400, `The free assistant's model provider refused the request (HTTP ${up.status}). Try again, or add your own key in ⚙ AI model settings.`, { "X-Tempel-Free-Left": String(a.left) });
  }
  res.status(200);
  res.setHeader("Content-Type", up.headers.get("content-type") || "text/event-stream");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("X-Tempel-Free-Left", String(a.left));
  res.setHeader("X-Nsdeploy-LLM-Route", "publisher-funded");
  try {
    const reader = up.body.getReader();
    for (;;) { const { done, value } = await reader.read(); if (done) break; res.write(value); }
  } catch { /* client went away or upstream cut: end what we have */ }
  res.end();
}

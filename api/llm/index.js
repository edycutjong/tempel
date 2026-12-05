// Publisher-funded default router (agent-manifest.json llm_router.publisher_funded) — NOT ENABLED YET.
// The capped Otari proxy (per-session, per-IP, global and /judge buckets; model allow-list; body and
// tool limits; kill switch) ships in P1d. Until then it refuses honestly; the runtime shows this
// plain-text refusal as written and the visitor can add their own key in ⚙ AI model settings.
export default function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.status(503).send("Tempel's free default model is not switched on yet. Add your own key (Otari, OpenRouter, Google, OpenAI, Anthropic or Groq) in ⚙ AI model settings to chat now. Checking cards works without any key.");
}

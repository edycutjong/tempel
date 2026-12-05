// GET /api/trust/revocations/<kid> — the issuer's SIGNED revocation list, read from Vercel Edge
// Config and returned byte-for-byte. The transport is untrusted: browsers accept a list only if its
// ECDSA signature verifies against the pinned issuer key and its seq is not a replay (paper-peer
// acceptRevocationList). This function holds a READ token only; it cannot sign or publish.
export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") return res.status(405).json({ error: "GET only" });
  const kid = String(req.query.kid || "");
  if (!/^[0-9a-f]{8}$/.test(kid)) return res.status(400).json({ error: "kid must be 8 hex characters" });
  const conn = process.env.EDGE_CONFIG;
  if (!conn) return res.status(503).json({ error: "revocation store not configured" });
  const u = new URL(conn);
  const id = u.pathname.replace(/^\//, "");
  const token = u.searchParams.get("token");
  let r, text;
  try {
    r = await fetch(`https://edge-config.vercel.com/${id}/item/rev_${kid}?token=${encodeURIComponent(token)}`);
    text = r.ok ? await r.text() : "";
  } catch {
    // A thrown fetch would surface as a bare 500 without the CORS header above; say what failed instead.
    return res.status(502).json({ error: "revocation store unreachable" });
  }
  if (r.status === 404 || (r.ok && !text.trim())) return res.status(404).json({ error: "no list for this issuer" });
  if (!r.ok) return res.status(502).json({ error: "revocation store unavailable" });
  res.setHeader("Content-Type", "application/json");
  return res.status(200).send(text);
}

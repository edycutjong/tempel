// Local server that applies vercel.json exactly as the deploy does — rewrites and headers (CSP with
// require-trusted-types-for 'script', Permissions-Policy, CORS) — so local e2e runs under the
// production policy. /api/trust/revocations/<kid> is proxied to the live endpoint (the issuer's
// real signed list; the page verifies the signature either way); /api/llm answers like the
// deployed stub until P1d ships the capped router.
//   node scripts/serve-local.mjs [--port 8190]
import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "site");
const config = JSON.parse(readFileSync(join(ROOT, "vercel.json"), "utf8"));
const portArg = process.argv.indexOf("--port");
const PORT = portArg > 0 ? Number(process.argv[portArg + 1]) : 8190;
const LIVE = "https://tempel.edycu.dev";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".hocon": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".wasm": "application/wasm" };
const toRe = (src) => new RegExp(`^${src.replace(/:(\w+)\*/g, "(?<$1>.*)").replace(/:(\w+)/g, "(?<$1>[^/]+)")}$`);
const rewrites = config.rewrites.map((r) => ({ re: toRe(r.source), dest: r.destination }));
const headerRules = config.headers.map((h) => ({ re: toRe(h.source), headers: h.headers }));

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  let path = decodeURIComponent(url.pathname);
  const headers = {};
  for (const rule of headerRules) if (rule.re.test(path)) for (const { key, value } of rule.headers) headers[key] = value;

  if (/^\/api\/trust\/revocations\/[0-9a-f]{8}$/.test(path)) {
    try {
      const live = await fetch(`${LIVE}${path}`, { cache: "no-store" });
      res.writeHead(live.status, { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" });
      res.end(await live.text());
    } catch (e) {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String(e.message) }));
    }
    return;
  }
  if (path.startsWith("/api/llm")) {
    res.writeHead(503, { "content-type": "application/json", "access-control-allow-origin": "*" });
    res.end(JSON.stringify({ error: { message: "The site-paid default model is not switched on yet; add your own key in AI model settings." } }));
    return;
  }
  for (const r of rewrites) if (r.re.test(path) && !r.dest.startsWith("/api/")) { path = r.dest; break; }
  if (path.endsWith("/")) path += "index.html";
  const file = normalize(join(SITE, path));
  if (!file.startsWith(SITE) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-cache", ...headers });
  res.end(readFileSync(file));
});
server.listen(PORT, () => console.log(`serving site/ with vercel.json headers on http://localhost:${PORT}`));

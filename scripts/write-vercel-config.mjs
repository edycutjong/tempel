// Writes vercel.json for tempel.edycu.dev. The runtime's mountApp injects one <style> (BASE_CSS,
// runtime/ui.js); its CSP hash is taken from the REAL rendered page in Chromium, not guessed.
//   node scripts/write-vercel-config.mjs
import { spawn } from "node:child_process";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "site");
// Serve site/ with the sponsor's own local server (sends the same CORS headers as hosting).
const server = spawn(process.execPath, [join(ROOT, "vendor/agentify-website/scripts/serve_site.mjs"), SITE, "--port", "8188"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1200));
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
const page = await browser.newPage();
await page.goto("http://localhost:8188/");
await page.waitForFunction(() => [...document.querySelectorAll("style")].some((s) => s.textContent.length > 1000), null, { timeout: 30000 });
const styles = await page.evaluate(() => [...document.querySelectorAll("style")].map((s) => s.textContent));
await browser.close();
server.kill();
const hashes = styles.map((t) => `'sha256-${createHash("sha256").update(t, "utf8").digest("base64")}'`);
// The static pages beside the app (/about landing, /pitch deck, /architecture.html) carry one inline <style> each; hash it from the file
// (style text is raw, so the file bytes are exactly what the browser hashes). test/pages.test.mjs keeps them in sync.
for (const p of ["about/index.html", "pitch/index.html", "architecture.html"]) {
  const f = join(SITE, p);
  if (!existsSync(f)) continue;
  for (const m of readFileSync(f, "utf8").matchAll(/<style>([\s\S]*?)<\/style>/g)) hashes.push(`'sha256-${createHash("sha256").update(m[1], "utf8").digest("base64")}'`);
}

const MIRRORS = ["https://kartu.edycu.dev", "https://kartu-1.edycu.dev", "https://kartu-2.edycu.dev", "https://kartu-3.edycu.dev"];
// BYOK provider APIs the runtime's settings panel offers (runtime/ui.js API_KEY_PROVIDERS, otari-connect.js,
// openrouter-connect.js). A custom Provider URL outside this list is blocked by design: connect-src limits
// where an injected agent could send data.
const PROVIDERS = ["https://api.otari.ai", "https://eu.api.otari.ai", "https://otari.ai", "https://openrouter.ai", "https://api.openai.com", "https://api.anthropic.com", "https://api.groq.com", "https://generativelanguage.googleapis.com"];
const csp = [
  "default-src 'self'",
  "script-src 'self'",
  `style-src-elem 'self' ${hashes.join(" ")}`,
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  `connect-src 'self' https://tempel.edycu.dev ${PROVIDERS.join(" ")} ${MIRRORS.join(" ")}`,
  "frame-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "require-trusted-types-for 'script'",
  "trusted-types agentify-website tempel",
].join("; ");
// The app may not be framed by others; the action bridge MUST be (other agentic websites load
// /bridge/action-bridge.html in a hidden frame to call verify_card — sponsor check_partner.mjs).
const appCsp = `${csp}; frame-ancestors 'self'`;
const bridgeCsp = `${csp}; frame-ancestors *`;

const cors = [{ key: "Access-Control-Allow-Origin", value: "*" }];
const config = {
  $schema: "https://openapi.vercel.sh/vercel.json",
  outputDirectory: "site",
  buildCommand: "",
  installCommand: "",
  cleanUrls: false,
  trailingSlash: false,
  functions: { "api/llm/index.js": { maxDuration: 60 } },
  rewrites: [{ source: "/K/:code", destination: "/index.html" }, { source: "/judge", destination: "/index.html" }, { source: "/kartu", destination: "/kartu.html" }, { source: "/about", destination: "/about/index.html" }, { source: "/pitch", destination: "/pitch/index.html" }, { source: "/api/llm/:path*", destination: "/api/llm?path=:path*" }],
  headers: [
    {
      source: "/((?!bridge/).*)",
      headers: [
        { key: "Content-Security-Policy", value: appCsp },
        { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Content-Type-Options", value: "nosniff" },
      ],
    },
    { source: "/(agent-manifest.json|pasar.network.json|pasar.hocon|links.json|agent-mcp.json)", headers: cors },
    { source: "/.well-known/(.*)", headers: cors },
    {
      source: "/bridge/(.*)",
      headers: [
        ...cors,
        { key: "Content-Security-Policy", value: bridgeCsp },
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Content-Type-Options", value: "nosniff" },
      ],
    },
    { source: "/runtime/(.*)", headers: cors },
    { source: "/trust/(.*)", headers: [...cors, { key: "Cache-Control", value: "no-cache" }] },
    { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }, { key: "Service-Worker-Allowed", value: "/" }] },
  ],
};
writeFileSync(join(ROOT, "vercel.json"), `${JSON.stringify(config, null, 2)}\n`);
console.log(`vercel.json written; ${styles.length} runtime <style> hash(es): ${hashes.join(" ")}`);

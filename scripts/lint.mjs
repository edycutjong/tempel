// Dependency-free lint: every .js/.mjs parses, and the hygiene rules from CONTRIBUTING.md hold.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { spawnSync } from "node:child_process";
const SKIP = new Set(["node_modules", ".git", ".vercel", "vendor", "runtime", "libs"]);
const files = [];
(function walk(d) {
  for (const n of readdirSync(d)) {
    if (SKIP.has(n)) continue;
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p); else if ([".js", ".mjs"].includes(extname(p))) files.push(p);
  }
})(".");
let bad = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ["--check", f], { encoding: "utf8" });
  if (r.status !== 0) { bad++; console.error(`SYNTAX ${f}\n${r.stderr}`); }
  if ((f.startsWith("site/") || f.startsWith("consumer/"))) {
    const s = readFileSync(f, "utf8");
    if (/\.(inner|outer)HTML\s*\+?=|insertAdjacentHTML|document\.write\(/.test(s)) { bad++; console.error(`TRUSTED-TYPES-SINK ${f}`); }
    if (/["']EVERY_SITE["']\s*[,\]}]/.test(s) && /write|action/i.test(s) && !/never EVERY_SITE/i.test(s)) { bad++; console.error(`EVERY_SITE ${f}`); }
  }
}
console.log(`lint: ${files.length} files, ${bad} problems`);
process.exit(bad ? 1 : 0);

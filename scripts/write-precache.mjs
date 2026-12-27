// Writes site/precache.json (every file the app needs offline) and stamps its content hash into
// sw.js as PRECACHE_VERSION, so a deploy that changes any of them installs a fresh shell cache.
//   node scripts/write-precache.mjs
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "site");
const SKIP = [/^runtime\/langchain-runner\.mjs$/, /^runtime\/generated\/agent-runner\.bundle\.js$/, /^runtime\/README\.md$/, /\.hocon$/, /^precache\.json$/, /^sw\.js$/, /^runtime\.lock$/, /LICENSE/, /^vendor\/libs\/LOCK\.json$/, /^bridge\//, /^judge\/cards\/.*\.json$/, /^og-image\.jpg$/, /^about\//, /^pitch\//, /^architecture(\/|\.html$)/]; // about/, pitch/, architecture: the landing, deck and diagram page, not the offline app
const files = [];
(function walk(dir) {
  for (const f of readdirSync(dir).sort()) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { walk(p); continue; }
    const rel = relative(SITE, p).split("\\").join("/");
    if (SKIP.some((re) => re.test(rel))) continue;
    files.push(`/${rel}`);
  }
})(SITE);
// The deck's card JSON is read by the sandbox step; keep C1-C3 only.
for (const c of ["C1", "C2", "C3"]) files.push(`/judge/cards/${c}.json`);
files.unshift("/", "/kartu", "/judge");
const h = createHash("sha256");
for (const f of files) if (!["/", "/kartu", "/judge"].includes(f)) h.update(f).update(readFileSync(join(SITE, f)));
const version = h.digest("hex").slice(0, 12);
writeFileSync(join(SITE, "precache.json"), `${JSON.stringify({ version, files }, null, 1)}\n`);
const sw = readFileSync(join(SITE, "sw.js"), "utf8").replace(/const PRECACHE_VERSION = "[^"]*";/, `const PRECACHE_VERSION = "${version}";`);
writeFileSync(join(SITE, "sw.js"), sw);
console.log(`precache ${files.length} files, version ${version}`);

// Vendors the two third-party browser libraries and the three fonts into site/ (no build step
// at deploy time; the site stays plain static files):
//   site/vendor/libs/jsqr.mjs     jsQR 1.4.0 (Apache-2.0) — QR decoder, the BarcodeDetector fallback
//   site/vendor/libs/qrcode.mjs   qrcode 1.5.4 (MIT)      — QR encoder for /kartu and /judge sandbox cards
//   site/fonts/*.woff2            Bowlby One, Figtree, Courier Prime (SIL OFL 1.1, via @fontsource)
// and writes site/vendor/libs/LOCK.json (SHA-256 of every vendored file), which a test checks.
//   node scripts/vendor-libs.mjs
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LIBS = join(ROOT, "site/vendor/libs");
const FONTS = join(ROOT, "site/fonts");
mkdirSync(LIBS, { recursive: true });
mkdirSync(FONTS, { recursive: true });

const banner = (name, version, license) => ({ js: `// ${name} ${version} (${license}) — bundled unmodified by scripts/vendor-libs.mjs` });
const ver = (pkg) => JSON.parse(readFileSync(join(ROOT, "node_modules", pkg, "package.json"), "utf8")).version;

await build({
  stdin: { contents: 'import jsQR from "jsqr"; export default jsQR;', resolveDir: ROOT },
  bundle: true, format: "esm", platform: "browser", minify: true, legalComments: "inline",
  banner: banner("jsQR", ver("jsqr"), "Apache-2.0"), outfile: join(LIBS, "jsqr.mjs"),
});
await build({
  stdin: { contents: 'import QR from "qrcode/lib/browser.js"; export const create = QR.create; export default QR;', resolveDir: ROOT },
  bundle: true, format: "esm", platform: "browser", minify: true, legalComments: "inline",
  banner: banner("qrcode", ver("qrcode"), "MIT"), outfile: join(LIBS, "qrcode.mjs"),
});
copyFileSync(join(ROOT, "node_modules/jsqr/LICENSE"), join(LIBS, "LICENSE-jsqr.txt"));
copyFileSync(join(ROOT, "node_modules/qrcode/license"), join(LIBS, "LICENSE-qrcode.txt"));

const fonts = [
  ["@fontsource/bowlby-one", "bowlby-one-latin-400-normal.woff2"],
  ["@fontsource/figtree", "figtree-latin-400-normal.woff2"],
  ["@fontsource/figtree", "figtree-latin-600-normal.woff2"],
  ["@fontsource/figtree", "figtree-latin-800-normal.woff2"],
  ["@fontsource/courier-prime", "courier-prime-latin-400-normal.woff2"],
  ["@fontsource/courier-prime", "courier-prime-latin-700-normal.woff2"],
];
for (const [pkg, file] of fonts) copyFileSync(join(ROOT, "node_modules", pkg, "files", file), join(FONTS, file));
writeFileSync(join(FONTS, "LICENSE.txt"), "Bowlby One, Figtree and Courier Prime are licensed under the SIL Open Font License 1.1 (https://openfontlicense.org). Files from @fontsource packages.\n");

const lock = {};
for (const dir of [LIBS, FONTS]) {
  for (const f of readdirSync(dir).sort()) {
    if (f === "LOCK.json") continue;
    lock[`${dir === LIBS ? "vendor/libs" : "fonts"}/${f}`] = createHash("sha256").update(readFileSync(join(dir, f))).digest("hex");
  }
}
writeFileSync(join(LIBS, "LOCK.json"), `${JSON.stringify({ jsqr: ver("jsqr"), qrcode: ver("qrcode"), files: lock }, null, 2)}\n`);
console.log(`vendored ${Object.keys(lock).length} files`);

// Copies packages/paper-peer/src → site/vendor/paper-peer (the browser imports it from there).
// test/vendor-sync.test.mjs fails if the copy drifts.
import { cpSync, rmSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dst = join(root, "site/vendor/paper-peer");
rmSync(dst, { recursive: true, force: true });
mkdirSync(dst, { recursive: true });
cpSync(join(root, "packages/paper-peer/src"), dst, { recursive: true });
console.log("synced packages/paper-peer/src → site/vendor/paper-peer");

// Pre-submission interaction QA on a LIVE origin: (1) every href resolves, (2) every visible interactive
// element gives measurable hover feedback (byte-diff of an element screenshot, transitions waited out) and
// keyboard-focus feedback (focused vs unfocused screenshot differ), (3) every in-page #anchor has a target.
// Elements are grouped by page+tag+class so one failing CLASS is one finding.
//   node scripts/interaction-qa.mjs [origin]   → evidence/interaction-qa.json ; exit 1 on any finding
import { chromium } from "playwright";
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ORIGIN = (process.argv[2] || "https://tempel.edycu.dev").replace(/\/$/, "");
const PAGES = ["/", "/judge", "/kartu", "/about", "/pitch"];
const SEL = "a[href], button, summary, input:not([type=hidden]), textarea, select, [role=button], [role=tab]";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOT = { animations: "disabled", caret: "initial" };
// Outlines and shadows are painted OUTSIDE the element box, so shoot a padded clip around it.
async function shoot(page, el) {
  const b = await el.boundingBox();
  const pad = 10;
  const clip = { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), width: Math.min(b.width, 900) + 2 * pad, height: Math.min(b.height, 400) + 2 * pad };
  return page.screenshot({ ...SHOT, clip });
}

const browser = await chromium.launch();
const out = { origin: ORIGIN, ran_at: new Date().toISOString(), links: [], classes: [], findings: [] };
const seenHref = new Map();

for (const path of PAGES) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: "block" });
  const page = await ctx.newPage();
  await page.goto(ORIGIN + path);
  await page.waitForSelector("body[data-ready='1']", { timeout: 30000 }).catch(() => {});
  await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
  await sleep(1500); // the chat panel mounts after boot
  await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
  await sleep(400);

  const hrefs = await page.$$eval("a[href]", (as) => as.map((a) => ({ href: a.getAttribute("href"), abs: a.href })));
  for (const h of hrefs) {
    if (h.href.startsWith("#")) {
      const ok = await page.$(h.href).then(Boolean).catch(() => false);
      out.links.push({ page: path, href: h.href, ok, kind: "anchor" });
      if (!ok) out.findings.push(`anchor ${h.href} on ${path} has no target`);
      continue;
    }
    if (seenHref.has(h.abs)) continue;
    let status = 0;
    try {
      const r = await fetch(h.abs, { method: "HEAD", redirect: "follow", headers: { "user-agent": "Mozilla/5.0" } });
      status = r.status;
      if (status === 405 || status === 403) status = (await fetch(h.abs, { redirect: "follow" })).status;
    } catch { status = -1; }
    seenHref.set(h.abs, status);
    out.links.push({ page: path, href: h.href, status, kind: "link" });
    if (status < 200 || status >= 400) out.findings.push(`dead link ${h.abs} (${status}) on ${path}`);
  }

  const done = new Set();
  for (const el of await page.$$(SEL)) {
    // The chat panel re-renders and closes its settings <details>; open the ancestors right before measuring.
    await el.evaluate((e) => { let d = e.closest("details"); while (d) { d.open = true; d = d.parentElement ? d.parentElement.closest("details") : null; } }).catch(() => {});
    const info = await el.evaluate((e) => {
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      return {
        tag: e.tagName.toLowerCase(), cls: String(e.className?.baseVal ?? e.className), type: e.type || "",
        vis: r.width > 4 && r.height > 4 && cs.visibility !== "hidden" && cs.display !== "none" && cs.pointerEvents !== "none",
        dis: !!e.disabled, label: (e.textContent || e.value || e.getAttribute("aria-label") || e.id || "").trim().slice(0, 30),
      };
    }).catch(() => null);
    if (!info || !info.vis || info.dis) continue;
    const sig = `${path}|${info.tag}|${info.type}|${info.cls.trim()}`;
    if (done.has(sig)) continue;
    done.add(sig);
    await el.scrollIntoViewIfNeeded().catch(() => {});
    await page.mouse.move(0, 0);
    await sleep(700);
    let hover = null, focus = null;
    try {
      const before = await shoot(page, el);
      await el.hover({ timeout: 3000 });
      await sleep(450);
      hover = Buffer.compare(before, await shoot(page, el)) !== 0;
      await page.mouse.move(0, 0);
      await sleep(300);
      const unfocused = await shoot(page, el);
      await page.keyboard.press("Tab"); // put the keyboard modality in place so :focus-visible applies
      await el.focus();
      await sleep(350);
      const isFocused = await el.evaluate((e) => e === document.activeElement);
      focus = isFocused ? Buffer.compare(unfocused, await shoot(page, el)) !== 0 : null;
      await el.evaluate((e) => e.blur());
    } catch (e) {
      out.classes.push({ sig, label: info.label, error: String(e.message).split("\n")[0] });
      continue;
    }
    out.classes.push({ sig, label: info.label, hover, focus });
    if (!hover) out.findings.push(`no hover feedback: ${sig} "${info.label}"`);
    if (focus === false) out.findings.push(`no focus feedback: ${sig} "${info.label}"`);
  }
  await ctx.close();
}
await browser.close();
out.summary = {
  links: out.links.length,
  dead: out.links.filter((l) => l.kind === "link" && (l.status < 200 || l.status >= 400)).length,
  classes: out.classes.length,
  errors: out.classes.filter((c) => c.error).length,
  findings: out.findings.length,
};
writeFileSync(join(ROOT, "evidence/interaction-qa.json"), `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify(out.summary), "\n" + out.findings.join("\n"));
process.exit(out.findings.length ? 1 : 0);

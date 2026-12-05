// The one page object, shared by the page, site-actions.js and site.js (import it by this URL
// everywhere, with no ?v= query, or each importer gets its own copy of the state).
import { Noticeboard } from "./page.js";
import { DomView } from "./view.js";

const inBrowser = typeof window !== "undefined" && typeof document !== "undefined" && document.getElementById("verdict");
const view = inBrowser ? new DomView() : null;
const page = new Noticeboard({ view });

async function start() {
  if (!view) return page;
  view.renderNotices();
  const cards = await page.load();
  view.renderCard(cards.c1);
  view.renderLink(page.link);
  const wire = (id, args) => document.getElementById(id)?.addEventListener("click", () => { void page.checkCard(args); });
  wire("btn-check", { card: "c1", with_bundle: true });
  wire("btn-nobundle", { card: "c1", with_bundle: false });
  wire("btn-tamper", { card: "c1_tampered", with_bundle: true });
  wire("btn-revoked", { card: "c4_revoked", with_bundle: true });
  await page.checkCard({ card: "c1", with_bundle: true });
  return page;
}

export const App = { page, ready: start() };
// A failed start must not stop the rest of the page; the status line says what failed.
App.ready.catch((e) => { console.error("Tetangga page start failed", e); });

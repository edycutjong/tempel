// The page object. Built once; the page's own buttons, site-actions.js (agents) and
// bridge-actions.js (other agentic websites) all call App.page.
import { Market, issuersFromTrustList, httpRevocationFetcher, localSeqStore, localListStore, readBounded } from "./market.js";

const SITE = new URL("../", import.meta.url);

async function fetchJson(url, init) {
  const res = await fetch(url, init);
  if (!res.ok) return null;
  return res.json();
}

export const App = {
  page: new Market({
    fetchRevocationList: httpRevocationFetcher(),
    fetchBundle: async (url) => {
      // Untrusted host: never buffer more than a printable bundle could be.
      return readBounded(await fetch(url, { credentials: "omit" }));
    },
    // No "noopener" feature string: with it window.open() returns null and "opened" could never be
    // known. The opener link is cut by hand instead.
    openWindow: (url) => {
      if (typeof window === "undefined") return null;
      const w = window.open(url, "_blank");
      if (w) { try { w.opener = null; } catch {} }
      return w;
    },
    issuerStore: {
      load: () => { try { return JSON.parse(localStorage.getItem("tempel-issuers-v1") || "[]"); } catch { return []; } },
      save: (list) => localStorage.setItem("tempel-issuers-v1", JSON.stringify(list)),
    },
    seqStore: localSeqStore(),
    listStore: localListStore(),
  }),
  ready: null,
};

App.ready = (async () => {
  // No trust list ⇒ no pinned issuers ⇒ every card shows TIDAK DIKENAL (fail closed).
  const trust = await fetchJson(new URL("trust/issuers.json", SITE), { cache: "no-cache" }).catch(() => null);
  App.page.issuers = issuersFromTrustList(trust);
  return App.page;
})();

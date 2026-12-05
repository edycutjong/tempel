// The page object. Built once; the page's own buttons, site-actions.js (agents) and
// bridge-actions.js (other agentic websites) all call App.page.
import { Market, issuersFromTrustList } from "./market.js";

const SITE = new URL("../", import.meta.url);

async function fetchJson(url, init) {
  const res = await fetch(url, init);
  if (!res.ok) return null;
  return res.json();
}

export const App = {
  page: new Market({
    // The Service Worker answers from its offline copy only when the network fails, and says so in a
    // header; the page then marks the list "offline copy" and refuses orders (they need a connection).
    fetchRevocationList: async (issuer) => {
      if (!issuer.revocation_url) return null;
      const res = await fetch(issuer.revocation_url, { cache: "no-store", credentials: "omit" });
      if (!res.ok) return null;
      const list = await res.json();
      return res.headers.get("x-tempel-cache") === "offline-copy" ? { __cached: true, list } : list;
    },
    fetchBundle: async (url) => {
      const res = await fetch(url, { credentials: "omit" });
      return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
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
    seqStore: {
      load: () => { try { return JSON.parse(localStorage.getItem("tempel-revocation-seq-v1") || "{}"); } catch { return {}; } },
      save: (o) => localStorage.setItem("tempel-revocation-seq-v1", JSON.stringify(o)),
    },
  }),
  ready: null,
};

App.ready = (async () => {
  // No trust list ⇒ no pinned issuers ⇒ every card shows TIDAK DIKENAL (fail closed).
  const trust = await fetchJson(new URL("trust/issuers.json", SITE), { cache: "no-cache" }).catch(() => null);
  App.page.issuers = issuersFromTrustList(trust);
  return App.page;
})();

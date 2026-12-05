// Draws the verdict. Every string goes in through textContent: this page has no innerHTML sink
// (and its Content-Security-Policy requires Trusted Types, so one would throw).
import { STATE_WORDS } from "./verifier.js";
import { SiteData } from "./site-data.js";

const $ = (id) => document.getElementById(id);
function el(tag, attrs = {}, text = null) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== null) e.textContent = text;
  return e;
}
const clear = (node) => { while (node.firstChild) node.firstChild.remove(); };

export class DomView {
  renderNotices() {
    const list = $("notices");
    clear(list);
    for (const n of SiteData.NOTICES) {
      const li = el("li", { class: "notice" });
      li.append(el("h3", {}, n.title), el("p", {}, n.text));
      list.append(li);
    }
  }

  renderCard(card) {
    $("card-name").textContent = card.seller;
    $("card-kunci").textContent = card.kunci_url;
    $("card-isi").textContent = card.b1;
  }

  renderError(reason) {
    const box = $("verdict");
    box.className = "verdict v-none";
    $("verdict-word").textContent = "NO VERDICT";
    $("verdict-why").textContent = reason;
    clear($("checks"));
    clear($("facts"));
  }

  render(cardName, withBundle, r) {
    const box = $("verdict");
    box.className = `verdict ${r.state === "verified" ? "v-ok" : r.state === "pointer_valid_bundle_unverified" ? "v-warn" : "v-bad"}`;
    const what = { c1: "the card on the board", c1_tampered: "a tampered copy (genuine kunci, altered bundle)", c4_revoked: "a card its issuer revoked" }[cardName];
    $("verdict-what").textContent = `${what}${withBundle ? "" : ", kunci only (no printed bundle)"}`;
    $("verdict-word").textContent = STATE_WORDS[r.state] || r.state;
    $("verdict-why").textContent = r.state === "verified"
      ? `Seller: ${r.seller}. Issuer: ${r.issuer}. Expires ${r.expires}.`
      : (r.revocation?.reason || r.reason || r.checks?.find((c) => !c.ok)?.detail || "");
    const checks = $("checks");
    clear(checks);
    for (const c of r.checks) {
      const li = el("li", { class: c.ok ? "ok" : "no" });
      li.append(el("b", {}, `${c.ok ? "pass" : "fail"} · ${c.id}`), el("span", {}, c.detail ? ` ${c.detail}` : ""));
      checks.append(li);
    }
    const facts = $("facts");
    clear(facts);
    const rows = [
      ["Verified by", "the paper-peer library, running in this page"],
      ["Issuer list", `${r.trust.url} (${r.trust.issuers} issuers, fetched ${r.trust.fetched_at.slice(11, 19)} UTC)`],
      ["Issuer key", r.issuer_key_fingerprint ? `SHA-256 ${r.issuer_key_fingerprint}…` : "not in the list"],
      ["Revocation list", r.revocation ? `${r.revocation.status}, seq ${r.revocation.seq ?? "-"}, ${r.revocation.source}${r.revocation.detail ? ` (${r.revocation.detail})` : ""}${r.revocation.as_of ? `, issued ${r.revocation.as_of.slice(0, 16)}Z` : ""}` : "not reached (card stopped earlier)"],
      ["Bundle digest", r.digest ? (r.digest.computed ? `signed ${r.digest.signed.slice(0, 16)}… · computed ${r.digest.computed.slice(0, 16)}… · ${r.digest.equal ? "equal" : "DIFFERENT"}` : `signed ${r.digest.signed.slice(0, 16)}… · no bytes to compare`) : "not reached"],
    ];
    for (const [k, v] of rows) facts.append(el("dt", {}, k), el("dd", {}, v));
  }

  renderLink(link) {
    $("link-state").textContent = link.linked
      ? `Linked. The stall's agent was materialised from the bytes that verified on this page; its files are served from this origin's Service Worker pin (${link.network_url}).`
      : "Not linked. Ask the assistant what the stall sells and it links the stall only after the card verifies here.";
  }
}

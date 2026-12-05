// The page's own UI over App.page (no innerHTML: the page runs under Trusted Types).
import { App } from "./app.js";

const STAMP = {
  verified: "SESUAI — verified", unknown_issuer: "TIDAK DIKENAL — unknown issuer", forged: "PALSU — forged or altered",
  expired: "KEDALUWARSA — expired", not_yet_valid: "BELUM BERLAKU — not yet valid", revoked: "DICABUT — revoked",
  pointer_valid_bundle_unverified: "BELUM LENGKAP — signature valid, contents not checked (no bytes)", not_a_card: "BUKAN KARTU — not a Tempel card",
};

const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };

function showVerdict(v) {
  document.querySelector("#verdict").textContent = `${STAMP[v.state] || v.state}${v.bundle ? ` · ${v.bundle.n}` : ""}${v.printedHost && v.printedHost !== location.host ? ` · printed host: ${v.printedHost}` : ""}`;
  const list = document.querySelector("#checks");
  list.replaceChildren(...(v.checks || []).map((c) => el("li", `${c.ok ? "✓" : "✗"} ${c.id}${c.detail ? ` — ${c.detail}` : ""}${c.source ? ` (${c.source})` : ""}`, c.ok ? "ok" : "bad")));
}

function renderSlots() {
  const { slots } = App.page.cardsInHand();
  document.querySelector("#slots").replaceChildren(...slots.map((s) => {
    const li = el("li", null, `slot ${s.state}`);
    li.append(el("strong", `Slot ${s.slot}: `), el("span", s.state === "empty" ? "empty" : `${STAMP[s.state] || s.state}${s.seller ? ` · ${s.seller}` : ""}${s.reason ? ` · ${s.reason}` : ""}`));
    if (s.state !== "empty") {
      const b = el("button", "Remove");
      b.type = "button";
      b.addEventListener("click", () => App.page.removeCard(s.slot));
      li.append(" ", b);
    }
    return li;
  }));
}

async function main() {
  await App.ready;
  App.page.onChange(renderSlots);
  renderSlots();
  const form = document.querySelector("#card-form");
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const text = form.kunci.value.trim();
    const bundle = form.isi.value.trim() || null;
    const r = await App.page.loadCard({ text, bundle });
    showVerdict(r.verdict);
    if (!r.ok) document.querySelector("#verdict").textContent += ` · ${r.reason}`;
  });
  // The printed kunci URL (stock camera path): /K/<base32> verifies on load.
  if (location.pathname.startsWith("/K/")) {
    form.kunci.value = `${location.origin}${location.pathname}`;
    showVerdict(await App.page.verify({ text: form.kunci.value }));
  }
}
main();

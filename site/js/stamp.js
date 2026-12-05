// CapBasah — the wet rubber stamp a fotokopi kiosk presses beside "sesuai dengan aslinya".
// The ring text is built from the REAL values of the check (issuer kid, bundle digest, list seq),
// so the stamp is evidence, not decoration. It never covers a QR code (callers place it on the
// typed fields). SVG built with createElementNS: no innerHTML under Trusted Types.
const SVG = "http://www.w3.org/2000/svg";
let uid = 0;

export const STATES = {
  verified: { word: ["SESUAI", "ASLINYA"], gloss: "matches the original", tone: "after" },
  revoked: { word: ["DICABUT"], gloss: "revoked", tone: "revoked" },
  forged: { word: ["PALSU"], gloss: "tampered", tone: "revoked" },
  unknown_issuer: { word: ["TIDAK", "DIKENAL"], gloss: "unknown issuer", tone: "revoked" },
  expired: { word: ["KEDALU-", "WARSA"], gloss: "expired", tone: "revoked" },
  not_yet_valid: { word: ["BELUM", "BERLAKU"], gloss: "not yet valid", tone: "revoked" },
  pointer_valid_bundle_unverified: { word: ["BELUM", "LENGKAP"], gloss: "contents not checked", tone: "before" },
  not_a_card: { word: ["BUKAN", "KARTU"], gloss: "not a Tempel card", tone: "before" },
};

const el = (tag, attrs = {}, text = null) => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text != null) e.textContent = text;
  return e;
};

/**
 * @param {object} v a verdict from Market.verify (state, kid, issuer, bundleBytes digest via pointer, revocation)
 * @param {object} [opts] { size: px, ghost: bool (Kartu preview), press: bool (animate) }
 */
export function capBasah(v, { size = 132, ghost = false, press = false } = {}) {
  const state = STATES[v?.state] ? v.state : "not_a_card";
  const def = STATES[state];
  const local = state === "verified" && v.issuer && v.issuer.class !== "pinned";
  const stale = state === "verified" && v.revocation && v.revocation.status !== "fresh";
  const tone = ghost ? "before" : local ? "lokal" : def.tone;
  const id = `cb${++uid}`;
  const svg = el("svg", { viewBox: "0 0 120 120", width: size, height: size, class: `cap cap-${tone}${stale ? " cap-stale" : ""}${press ? " cap-press" : ""}${ghost ? " cap-ghost" : ""}`, role: "img" });
  const label = ghost ? "Will be stamped by the verifier" : `${def.word.join(" ").replace("- ", "")} — ${def.gloss}${v?.issuer?.name ? `, issuer ${v.issuer.name}` : ""}${stale ? ", revocation list not fresh" : ""}`;
  svg.setAttribute("aria-label", label);

  // Ink: a light turbulence erosion so the stamp reads as pressed rubber, never as a flat icon.
  const defs = el("defs");
  const f = el("filter", { id: `${id}f`, x: "-10%", y: "-10%", width: "120%", height: "120%" });
  f.append(
    el("feTurbulence", { type: "fractalNoise", baseFrequency: "0.85", numOctaves: "2", seed: String((v?.card_id || "0").charCodeAt(1) % 50), result: "n" }),
    el("feColorMatrix", { in: "n", type: "matrix", values: "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -1.6 1.25", result: "m" }),
    el("feComposite", { in: "SourceGraphic", in2: "m", operator: "in" }),
  );
  defs.append(f, el("path", { id: `${id}r`, d: "M60,60 m-47,0 a47,47 0 1,1 94,0 a47,47 0 1,1 -94,0" }));
  svg.append(defs);

  const g = el("g", { filter: ghost ? "" : `url(#${id}f)`, transform: `rotate(${ghost ? -6 : -9} 60 60)` });
  const dashed = local || ghost || stale;
  g.append(
    el("circle", { cx: 60, cy: 60, r: 56, fill: "none", "stroke-width": 3.2, class: "cap-ink", "stroke-dasharray": dashed ? "5 3" : "" }),
    el("circle", { cx: 60, cy: 60, r: 40, fill: "none", "stroke-width": 1.4, class: "cap-ink" }),
  );
  const ring = ghost ? "AKAN DICAP OLEH PEMERIKSA · WILL BE STAMPED BY THE VERIFIER · " : ringText(v, state);
  const t = el("text", { class: "cap-ring" });
  const tp = el("textPath", { href: `#${id}r`, startOffset: "0" }, ring);
  t.append(tp);
  g.append(t);
  const lines = ghost ? ["CAP", "DI SINI"] : def.word;
  const fs = lines.length === 1 ? (lines[0].length > 6 ? 17 : 20) : 15;
  lines.forEach((w, i) => {
    g.append(el("text", { x: 60, y: 60 + (i - (lines.length - 1) / 2) * (fs + 1) + fs * 0.36, "text-anchor": "middle", class: "cap-word", "font-size": fs }, w));
  });
  svg.append(g);
  return svg;
}

function ringText(v, state) {
  const kid = v?.kid ? `KID ${v.kid}` : "";
  const digest = v?.pointer?.digest ? `SHA ${[...v.pointer.digest.slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join("")}` : "";
  const seq = v?.revocation?.seq != null ? `LIST #${v.revocation.seq}` : "";
  const head = state === "verified" ? "SESUAI DENGAN ASLINYA" : state === "revoked" ? "DICABUT OLEH PENERBIT" : "DITOLAK · REFUSED";
  const parts = [head, kid, digest, seq, "TEMPEL"].filter(Boolean);
  let s = `${parts.join(" · ")} · `;
  while (s.length < 58) s += s;
  return s.slice(0, 64);
}

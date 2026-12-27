// The A5 card sheet — ONE renderer for /kartu's preview and print, the /judge sandbox cards and
// the deck images (scripts/render-cards.mjs rasterises this same SVG). Toner-friendly: ink on
// white, no backgrounds. Fixed layout (mm): kunci QR 50 mm top right with the host printed in words
// under it (a camera app follows whatever host a QR prints), isi QR 88 mm bottom left, typed card
// fields bottom right — where the verifier's stamp lands; the stamp never covers a code.
import { qrMatrix, qrPath } from "./qr.js";
import { hoursInWords, wibDate } from "../vendor/paper-peer/index.js";

const SVG = "http://www.w3.org/2000/svg";
const W = 148, H = 210;
const MENU_BOTTOM = 102, MIN_ROW = 3.6; // mm: last menu row's baseline limit; smallest readable row
const el = (tag, attrs = {}, text = null) => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) e.setAttribute(k, String(v));
  if (text != null) e.textContent = text;
  return e;
};
const rupiah = (n) => `Rp${Number(n).toLocaleString("id-ID")}`;

let clipSeq = 0;

function wrap(text, maxChars, maxLines, report = false) {
  // Words longer than a line are split hard, so no line is ever wider than maxChars.
  const words = String(text || "").split(/\s+/).filter(Boolean).flatMap((w) => w.match(new RegExp(`.{1,${maxChars}}`, "g")));
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= maxChars) cur += " " + w;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  const truncated = lines.length > maxLines;
  if (truncated) { lines.length = maxLines; lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, maxChars - 1)}…`; }
  return report ? { lines, truncated } : lines;
}

/**
 * @param {object} c { bundle, kunci (printed /K/ URL), isi (B1:… text), card_id, issuer, iat, exp, band: "DEMO"|"JUDGE SANDBOX"|null, host, ghost }
 * @returns {SVGSVGElement} an A5 sheet, width/height in mm
 */
export function renderSheet(c) {
  const b = c.bundle;
  const svg = el("svg", { xmlns: SVG, viewBox: `0 0 ${W} ${H}`, width: `${W}mm`, height: `${H}mm`, class: "a5", role: "img", "aria-label": `Tempel card: ${b.n}` });
  svg.append(el("rect", { x: 0, y: 0, width: W, height: H, fill: "#fff" }));
  const ink = "#1C1C1A";
  const T = (x, y, text, cls, attrs = {}) => svg.append(el("text", { x, y, class: cls, fill: ink, ...attrs }, text));

  // Band: DEMO sellers are fictional; JUDGE SANDBOX cards are signed by a key that lives in one tab.
  if (c.band) {
    svg.append(el("rect", { x: 6, y: 5, width: 82, height: 6.2, fill: "none", stroke: ink, "stroke-width": 0.5 }));
    T(8, 9.6, c.band === "DEMO" ? "DEMO · penjual fiktif · fictional seller" : c.band === "JUDGE SANDBOX" ? "JUDGE SANDBOX · kunci di satu tab · key in one tab" : c.band, "s-band");
  }

  // Seller name: the signboard, in the display face (wide: ~0.7 em per character, measured on the
  // deck renders). The largest size whose wrap fits 3 lines of 82 mm AND leaves the menu readable
  // rows above the isi code wins; the name is also
  // clipped at x = 88 mm so it can never enter the kunci's quiet zone.
  const sizes = [9.2, 8, 7, 6, 5.2];
  const tagLines = wrap(b.g, 44, 2), locLines = b.l ? wrap(b.l, 50, 2) : [];
  const menuTop = (size, n) => 14 + size + n * size * 1.02 + 1.5 + tagLines.length * 4.4 + locLines.length * 3.8 + 4.4;
  let fs = sizes[sizes.length - 1], lines = null;
  for (const size of sizes) {
    const cand = wrap(b.n, Math.floor(82 / (0.7 * size)), 3, true);
    if (!cand.truncated && (MENU_BOTTOM - menuTop(size, cand.lines.length)) / b.m.length >= MIN_ROW) { fs = size; lines = cand.lines; break; }
  }
  lines ||= wrap(b.n, Math.floor(82 / (0.7 * fs)), 3, true).lines;
  const clipId = `nameclip${++clipSeq}`;
  const clip = el("clipPath", { id: clipId });
  clip.append(el("rect", { x: 0, y: 0, width: 88.5, height: 60 }));
  svg.append(clip);
  const nameGroup = el("g", { "clip-path": `url(#${clipId})` });
  svg.append(nameGroup);
  let y = 14 + fs;
  for (const ln of lines) { nameGroup.append(el("text", { x: 6, y, class: "s-name", fill: ink, "font-size": fs }, ln)); y += fs * 1.02; }
  y += 1.5;
  for (const ln of tagLines) { T(6, y, ln, "s-tag"); y += 4.4; }
  for (const ln of locLines) { T(6, y + 0.4, ln, "s-loc"); y += 3.8; }

  // Menu: a ruled price list headed by the issue date — prices as printed, not live prices.
  y += 3.2;
  const printed = c.iat ? wibDate(c.iat) : "—";
  T(6, y, `HARGA PER ${printed} · prices as printed`, "s-head");
  svg.append(el("line", { x1: 6, y1: y + 1.2, x2: 88, y2: y + 1.2, stroke: ink, "stroke-width": 0.45 }));
  y += 1.2;
  // Rows tighten when the list is long: a menu row must never reach the isi code at y = 115.
  const step = Math.min(b.m.length > 9 ? 4.2 : 4.8, (MENU_BOTTOM - y) / b.m.length);
  for (const [, name, price] of b.m) {
    y += step;
    T(6, y, name, "s-item");
    T(88, y, rupiah(price), "s-price", { "text-anchor": "end" });
    svg.append(el("line", { x1: 6, y1: y + 1.1, x2: 88, y2: y + 1.1, stroke: "#9a9b94", "stroke-width": 0.18 }));
  }
  y += 5;
  T(6, Math.min(y, 107), hoursInWords(b.o, "id"), "s-hours");

  // Kunci (small code): the signed pointer, as the printed /K/ URL.
  const km = qrMatrix(c.kunci, "M");
  svg.append(qrPath(km, 93, 14, 50));
  const host = c.host || "tempel.edycu.dev";
  T(118, 68.5, "KUNCI · scan me", "s-qrlabel", { "text-anchor": "middle" });
  [`Pindai di ${host}`, "asli hanya bila dicap di situ", "genuine only when stamped there"].forEach((ln, i) => T(118, 73 + i * 3.4, ln, "s-host", { "text-anchor": "middle" }));

  // Isi (big code): the seller bundle itself, so a never-seen copy verifies with no host.
  const im = qrMatrix(c.isi, "M");
  svg.append(qrPath(im, 6, 115, 88));
  T(6, 112.2, "ISI · isi kartu, untuk cek tanpa internet · card contents, verifies offline", "s-qrlabel");

  // Typed fields — where the stamp lands.
  const fx = 99;
  const field = (yy, label, value, cls = "s-val") => {
    T(fx, yy, label, "s-flabel");
    const vals = Array.isArray(value) ? value : [value];
    vals.forEach((v, i) => T(fx, yy + 4.2 + i * 3.6, v, cls));
    svg.append(el("line", { x1: fx, y1: yy + 5.4 + (vals.length - 1) * 3.6, x2: 143, y2: yy + 5.4 + (vals.length - 1) * 3.6, stroke: "#9a9b94", "stroke-width": 0.18 }));
    return yy + 9.5 + (vals.length - 1) * 3.6;
  };
  let fy = 118;
  fy = field(fy, "KARTU · card id", c.card_id);
  fy = field(fy, "PENERBIT · issuer", wrap(c.issuer, 24, 3));
  fy = field(fy, "BERLAKU S/D · expires", c.exp ? wibDate(c.exp) : "—");
  fy = field(fy, "PESAN · order", (b.w && (c.caps ?? 31) & 4) ? "WhatsApp, via Tempel" : "—");
  if (c.ghost) {
    svg.append(el("circle", { cx: 121, cy: Math.min(fy + 22, 182), r: 19, fill: "none", stroke: "#76776F", "stroke-width": 0.6, "stroke-dasharray": "2 1.4" }));
    T(121, Math.min(fy + 21, 181), "CAP DI SINI", "s-ghost", { "text-anchor": "middle" });
    T(121, Math.min(fy + 25, 185), "stamped by the verifier", "s-ghost2", { "text-anchor": "middle" });
  }
  T(143, 205, "tempel · paper-peer v1", "s-foot", { "text-anchor": "end" });
  return svg;
}

/** Card JSON (site/judge/cards/*.json or a freshly issued card) + its bundle → renderSheet input. */
export function sheetInput(card, bundle, { iat, exp, caps, band = null, ghost = false } = {}) {
  return { bundle, kunci: card.kunci_url, isi: card.b1, card_id: card.card_id, issuer: card.issuer, iat: iat ?? card.iat, exp: exp ?? card.exp, caps, band, ghost };
}

let fontCss = null;
async function embeddedFonts() {
  if (fontCss) return fontCss;
  const faces = [["Bowlby One", "bowlby-one-latin-400-normal", 400], ["Figtree", "figtree-latin-400-normal", 400], ["Figtree", "figtree-latin-600-normal", 600], ["Courier Prime", "courier-prime-latin-400-normal", 400], ["Courier Prime", "courier-prime-latin-700-normal", 700]];
  const parts = [];
  for (const [family, file, weight] of faces) {
    try {
      const buf = new Uint8Array(await (await fetch(`/fonts/${file}.woff2`)).arrayBuffer());
      let bin = "";
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      parts.push(`@font-face{font-family:"${family}";font-weight:${weight};src:url(data:font/woff2;base64,${btoa(bin)}) format("woff2")}`);
    } catch { /* fallback faces still render; the codes are what matters */ }
  }
  fontCss = parts.join("");
  return fontCss;
}

export const SHEET_CSS = `.s-band{font:600 3.1px Figtree,sans-serif;letter-spacing:.06em}.s-name{font-family:"Bowlby One","Arial Black",sans-serif}.s-tag{font:600 3.7px Figtree,sans-serif}.s-loc{font:400 3.1px Figtree,sans-serif;fill:#5D5E58}.s-head{font:700 2.9px "Courier Prime",monospace;letter-spacing:.04em}.s-item{font:400 3.6px Figtree,sans-serif}.s-price{font:700 3.6px "Courier Prime",monospace}.s-hours{font:600 3.3px Figtree,sans-serif}.s-qrlabel{font:700 2.7px "Courier Prime",monospace;letter-spacing:.03em}.s-host{font:400 2.75px Figtree,sans-serif}.s-flabel{font:700 2.6px "Courier Prime",monospace;letter-spacing:.05em;fill:#5D5E58}.s-val{font:700 3.4px "Courier Prime",monospace}.s-ghost{font:700 3px "Courier Prime",monospace;fill:#76776F}.s-ghost2{font:400 2.3px Figtree,sans-serif;fill:#76776F}.s-foot{font:400 2.4px "Courier Prime",monospace;fill:#5D5E58}`;

/**
 * Rasterise a sheet to a canvas (fonts embedded in the image copy only — the inline page copy uses
 * the page's own CSS, so no <style> element is ever added to the live DOM under the CSP).
 */
export async function rasterSheet(svg, pxWidth = 1100) {
  const fonts = await embeddedFonts();
  let xml = new XMLSerializer().serializeToString(svg);
  xml = xml.replace(/^<svg([^>]*)>/, `<svg$1><style>${fonts}${SHEET_CSS}</style>`);
  const url = URL.createObjectURL(new Blob([xml], { type: "image/svg+xml" }));
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("sheet raster failed"));
      i.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = pxWidth;
    canvas.height = Math.round(pxWidth * H / W);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

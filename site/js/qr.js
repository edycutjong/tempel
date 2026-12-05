// QR in and out. Every in-app path decodes PIXELS (camera frame, uploaded photo, a deck card's
// image): BarcodeDetector first where the browser has it, jsQR as the fallback. A card carries two
// codes (kunci top right, isi bottom left of the fixed A5 layout), so when one pass finds fewer
// than two codes the decoder also reads each half of the frame on its own.
import { create } from "../vendor/libs/qrcode.mjs";
import jsQR from "../vendor/libs/jsqr.mjs";

const SVG = "http://www.w3.org/2000/svg";

/** QR matrix for a text (ECC M by default). */
export function qrMatrix(text, ecc = "M") {
  const q = create(text, { errorCorrectionLevel: ecc });
  return { version: q.version, size: q.modules.size, get: (r, c) => q.modules.get(r, c) };
}

/** One <path> of dark modules, in a size×size box at (x, y) of the caller's SVG units. */
export function qrPath(matrix, x, y, size) {
  const m = size / matrix.size;
  let d = "";
  for (let r = 0; r < matrix.size; r++) {
    let c = 0;
    while (c < matrix.size) {
      if (!matrix.get(r, c)) { c++; continue; }
      let run = 1;
      while (c + run < matrix.size && matrix.get(r, c + run)) run++;
      d += `M${(x + c * m).toFixed(3)} ${(y + r * m).toFixed(3)}h${(run * m).toFixed(3)}v${m.toFixed(3)}h${(-run * m).toFixed(3)}z`;
      c += run;
    }
  }
  const p = document.createElementNS(SVG, "path");
  p.setAttribute("d", d);
  p.setAttribute("fill", "#000");
  p.setAttribute("shape-rendering", "crispEdges");
  return p;
}

let detector;
function nativeDetector() {
  if (globalThis.__tempelForceJsqr || new URLSearchParams(globalThis.location?.search || "").get("decoder") === "jsqr") return null;
  if (detector !== undefined) return detector;
  detector = null;
  if ("BarcodeDetector" in globalThis) {
    try { detector = new globalThis.BarcodeDetector({ formats: ["qr_code"] }); } catch { detector = null; }
  }
  return detector;
}

const MAX_SIDE = 1800;

/** Draw any image source onto a canvas (downscaled to MAX_SIDE), returning the canvas. */
export function toCanvas(source, maxSide = MAX_SIDE) {
  const w = source.videoWidth || source.naturalWidth || source.width;
  const h = source.videoHeight || source.naturalHeight || source.height;
  const k = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * k);
  canvas.height = Math.round(h * k);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// jsQR at native resolution is defeated by toner noise on photocopies; a box-filtered downscale
// averages the noise out (measured in bench/decode-matrix.mjs), so each region is also tried at
// 0.6× and 0.4×.
function jsqrRegion(canvas, x, y, w, h, fast) {
  if (w < 40 || h < 40) return null;
  for (const k of fast ? [1, 0.5] : [1, 0.6, 0.4]) {
    const ow = Math.round(w * k), oh = Math.round(h * k);
    if (ow < 60 || oh < 60) break;
    const c = document.createElement("canvas");
    c.width = ow;
    c.height = oh;
    const cx = c.getContext("2d", { willReadFrequently: true });
    cx.imageSmoothingEnabled = true;
    cx.imageSmoothingQuality = "high";
    cx.drawImage(canvas, x, y, w, h, 0, 0, ow, oh);
    const img = cx.getImageData(0, 0, ow, oh);
    const hit = jsQR(img.data, ow, oh, { inversionAttempts: fast ? "dontInvert" : "attemptBoth" });
    if (hit?.data) return hit.data;
  }
  return null;
}

/**
 * Decode every QR in an image source.
 * @returns {Promise<{texts:string[], engine:"BarcodeDetector"|"jsQR"|"BarcodeDetector+jsQR", ms:number, width:number, height:number}>}
 */
export async function decodeCodes(source, { fast = false } = {}) {
  const t0 = performance.now();
  const canvas = source instanceof HTMLCanvasElement ? source : toCanvas(source);
  const found = new Set();
  let engine = "jsQR";
  const det = nativeDetector();
  if (det) {
    try {
      for (const b of await det.detect(canvas)) if (b.rawValue) found.add(b.rawValue);
      engine = "BarcodeDetector";
    } catch { /* fall through to jsQR */ }
  }
  if (found.size < 2) {
    const { width: W, height: H } = canvas;
    // Whole frame, then the halves of the fixed A5 layout (kunci top, isi bottom), then the layout's
    // own code quadrants (kunci top right, isi bottom left: jsQR reads a crop holding one code far
    // more reliably than a frame full of print), then left/right.
    const regions = [[0, 0, W, H], [0, 0, W, Math.ceil(H / 2)], [0, Math.floor(H / 2), W, Math.ceil(H / 2)],
      [Math.floor(W * 0.55), 0, Math.ceil(W * 0.45), Math.ceil(H * 0.45)], [0, Math.floor(H * 0.48), Math.ceil(W * 0.7), Math.ceil(H * 0.52)],
      [0, 0, Math.ceil(W / 2), H], [Math.floor(W / 2), 0, Math.ceil(W / 2), H]];
    for (const [x, y, w, h] of regions) {
      if (found.size >= 2) break;
      const text = jsqrRegion(canvas, x, y, w, h, fast);
      if (text && !found.has(text)) { found.add(text); if (engine === "BarcodeDetector") engine = "BarcodeDetector+jsQR"; }
    }
  }
  return { texts: [...found], engine, ms: Math.round(performance.now() - t0), width: canvas.width, height: canvas.height };
}

/** Load an image URL (same origin / blob) and resolve the decoded image element. */
export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`could not load image ${url}`));
    img.src = url;
  });
}

// The sponsor runtime's chat does not parse a link inside bold or a heading, so **[Stall](…/K/…)** showed the whole
// card address as text. The runtime stays unmodified: this turns that text back into a link after it is drawn, and only
// for this site's own card addresses (/K/<base32>). Anything else is left exactly as the runtime wrote it.
const CARD_LINK = /\[([^\[\]\n]{1,120})\]\((https:\/\/tempel\.edycu\.dev\/K\/[A-Z2-7]{40,400})\)/;

/** Splits text into plain strings and { label, href } parts; null when there is no card link in it. */
export function splitCardLinks(text) {
  const parts = [];
  let rest = String(text), m;
  while ((m = CARD_LINK.exec(rest))) {
    if (m.index) parts.push(rest.slice(0, m.index));
    parts.push({ label: m[1], href: m[2] });
    rest = rest.slice(m.index + m[0].length);
  }
  if (!parts.length) return null;
  if (rest) parts.push(rest);
  return parts;
}

function repair(root) {
  const doc = root.ownerDocument;
  const walk = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
  const hits = [];
  while (walk.nextNode()) {
    const n = walk.currentNode;
    if (n.data.includes("/K/") && n.parentElement && !n.parentElement.closest("a, code, pre, textarea, .user")) hits.push(n);
  }
  for (const n of hits) {
    const parts = splitCardLinks(n.data);
    if (!parts) continue;
    n.replaceWith(...parts.map((p) => {
      if (typeof p === "string") return p;
      const a = doc.createElement("a");
      a.href = p.href; a.textContent = p.label; a.target = "_blank"; a.rel = "noopener noreferrer";
      return a;
    }));
  }
}

/** Watches the chat and repairs card links as messages are drawn or redrawn. */
export function watchCardLinks(root) {
  if (!root) return;
  repair(root);
  new MutationObserver(() => repair(root)).observe(root, { childList: true, subtree: true, characterData: true });
}

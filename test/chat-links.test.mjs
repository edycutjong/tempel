import test from "node:test";
import assert from "node:assert/strict";
import { splitCardLinks } from "../site/js/chat-links.js";

const K = `https://tempel.edycu.dev/K/${"AEFFUQX2".repeat(20)}`;

test("a card link left as text becomes a link part, with the text around it kept", () => {
  assert.deepEqual(splitCardLinks(`1. [Nasi Uduk Bu Sari (DEMO)](${K}) (Slot 1)`), ["1. ", { label: "Nasi Uduk Bu Sari (DEMO)", href: K }, " (Slot 1)"]);
  assert.equal(splitCardLinks(`[A](${K})[B](${K})`).length, 2);
});

test("links to any other address, scheme or path are never touched", () => {
  for (const u of ["https://evil.example/K/" + "A".repeat(60), "javascript:alert(1)", "https://tempel.edycu.dev/kartu", "https://tempel.edycu.dev.evil.example/K/" + "A".repeat(60), K.replace("https", "http")]) assert.equal(splitCardLinks(`[Stall](${u})`), null, u);
  assert.equal(splitCardLinks("no link here /K/"), null);
});

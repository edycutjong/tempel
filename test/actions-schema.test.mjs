// Every action Tempel registers must pass the sponsor runtime's own schema check
// (runtime/actions.js checkSchema: a bounded JSON Schema subset; "pattern" is refused).
import test from "node:test";
import assert from "node:assert/strict";
import { checkSchema } from "../site/runtime/actions.js";

async function collect(path) {
  const defs = [];
  const mod = await import(path);
  mod.registerActions({ register: (d) => defs.push(d) });
  return defs;
}

test("site-actions: 4 local-only actions, schemas accepted by the runtime", async () => {
  globalThis.fetch ??= async () => ({ ok: false });
  const defs = await collect("../site/site-actions.js");
  assert.deepEqual(defs.map((d) => d.name), ["cards_in_hand", "card_offer", "plan_basket", "send_order"]);
  for (const d of defs) {
    assert.doesNotThrow(() => checkSchema(d.inputSchema), d.name);
    assert.equal(d.availability, "local-only");
  }
  assert.equal(defs.find((d) => d.name === "send_order").effect, "irreversible");
});

test("bridge: verify_card is a read shared with every site, schema accepted", async () => {
  const defs = await collect("../site/bridge/bridge-actions.js");
  assert.deepEqual(defs.map((d) => [d.name, d.effect, d.availability, d.callerOrigins]), [["verify_card", "read", "bridge", ["*"]]]);
  assert.doesNotThrow(() => checkSchema(defs[0].inputSchema));
});

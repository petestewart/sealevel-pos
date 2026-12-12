import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { BugHookClient, sanitizeBugInput, signBugPayload } from "../src/lib/bughook.ts";

// 1. Strip student names; keep clientId only
const clean = sanitizeBugInput({
  screen: "SaleScreen",
  summary: "Checkout button froze",
  clientId: "100041622",
  clientName: "Jane Doe",
  studentEmail: "jane@example.com",
  reportedBy: "Beth",
});
assert.equal(clean.clientId, "100041622");
assert.equal("clientName" in clean, false);
assert.equal("studentEmail" in clean, false);

// 2. Signature matches sealevel-hub's HMAC-SHA256 `${ts}.${rawBody}` format
const sig = signBugPayload("super-secret", "1700000000", '{"ok":true}');
const expected = "sha256=" + createHmac("sha256", "super-secret").update('1700000000.{"ok":true}').digest("hex");
assert.equal(sig, expected);

// 3. Offline retry queue holds report when hub is down and flushes when back online
let online = false;
const deliveredBodies = [];
const client = new BugHookClient(
  () => ({ url: "https://hub.example/hooks/pos-bug", secret: "super-secret" }),
  async (_url, init) => {
    if (!online) throw new Error("ECONNREFUSED");
    deliveredBodies.push(String(init.body));
    return new Response(JSON.stringify({ ok: true }), { status: 201 });
  },
  () => 1700000000000
);

const r1 = await client.submitOrQueue({ screen: "Roster", summary: "Offline tap", clientId: "12345" });
assert.equal(r1.delivered, false);
assert.equal(r1.queued, true);
assert.equal(client.getQueueLength(), 1);

online = true;
const flush = await client.flushQueue();
assert.equal(flush.flushed, 1);
assert.equal(flush.remaining, 0);
assert.equal(deliveredBodies.length, 1);

console.log("sealevel-pos bughook tests PASSED");

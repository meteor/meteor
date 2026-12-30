const assert = require("node:assert/strict");
const { Writable } = require("node:stream");
const test = require("node:test");

const { createResultGate } = require("../runtime/coordinator.js");
const { afterResponse } = require("../server/response.js");

test("HTTP results reject replays while the first acknowledgement is in flight", async () => {
  const gate = createResultGate();
  const waiting = gate.wait();
  const response = new Writable();
  const result = { accepted: true };
  assert.equal(gate.submit(afterResponse(response, result)), true);
  assert.equal(gate.submit({ accepted: false }), false);
  const pending = Symbol();
  assert.equal(await Promise.race([waiting, pending]), pending);
  response.end();
  assert.equal(await waiting, result);
  assert.equal(await gate.wait(), result);
});

test("a disconnect before the host waits still fails the HTTP result", async () => {
  const gate = createResultGate();
  const response = new Writable();
  assert.equal(gate.submit(afterResponse(response, { accepted: true })), true);
  response.destroy();
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(gate.wait(), { code: "ERR_STREAM_PREMATURE_CLOSE" });
});

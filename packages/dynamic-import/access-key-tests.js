"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { startServer } = require("./tests/access-key-test-server.js");

const serverFile = path.join(__dirname, "server.js");

function withPredictableMathRandom(fn) {
  const random = Math.random;
  Math.random = () => 0.5;
  try {
    return fn();
  } finally {
    Math.random = random;
  }
}

test("the server access key does not follow Math.random", () => {
  const [first, second] = withPredictableMathRandom(
    () => [startServer(serverFile).key, startServer(serverFile).key]
  );

  assert.notEqual(first, second);
  assert.equal(encodeURIComponent(first), first);
});

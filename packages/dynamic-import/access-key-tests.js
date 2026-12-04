"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const serverSource = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");

function startServer() {
  let handler;
  let clientKey;

  vm.runInNewContext(serverSource, {
    Buffer,
    Math,
    console: { error() {} },
    dynamicImportInfo: {
      "web.browser": { dynamicRoot: "/app/web.browser/dynamic" },
      server: { dynamicRoot: "/app/server/dynamic" },
    },
    Package: {
      webapp: {
        WebAppInternals: {
          meteorInternalHandlers: { use(url, fn) { handler = fn; } },
        },
        WebApp: { categorizeRequest: () => ({ arch: "web.browser" }) },
      },
    },
    require(name) {
      switch (name) {
        case "fs":
          return { readFileSync: file => file };
        case "./client.js":
          return { setSecretKey(key) { clientKey = key; } };
        case "./security.js":
          return {};
        case "meteor/meteor":
          return { Meteor: { startup: fn => fn(), isDevelopment: true } };
        case "meteor/inter-process-messaging":
          return { onMessage() {} };
        default:
          return require(name.startsWith("./") ? path.join(__dirname, name) : name);
      }
    },
  });

  function post(tree, query) {
    const request = Object.assign(new EventEmitter(), {
      method: "POST",
      headers: {},
      query,
    });
    const response = {
      setHeader() {},
      writeHead(status) { this.status = status; },
      end(body) { this.body = body; },
    };
    handler(request, response);
    request.emit("data", Buffer.from(JSON.stringify(tree)));
    request.emit("end");
    return { status: response.status, body: JSON.parse(response.body) };
  }

  return { key: clientKey, post };
}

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
    () => [startServer().key, startServer().key]
  );

  assert.notEqual(first, second);
  assert.equal(encodeURIComponent(first), first);
});

test("a request with the server access key reads server modules", () => {
  const server = startServer();

  assert.deepEqual(server.post({ "a.js": 1 }, { key: server.key }), {
    status: 200,
    body: { "a.js": "/app/server/dynamic/a.js" },
  });
});

test("a request without the server access key reads browser modules", () => {
  const server = startServer();
  const otherKey = startServer().key;

  for (const query of [
    {},
    { key: "" },
    { key: otherKey },
    { key: server.key.slice(0, -1) },
    { key: [server.key] },
  ]) {
    assert.deepEqual(server.post({ "a.js": 1 }, query), {
      status: 200,
      body: { "a.js": "/app/web.browser/dynamic/a.js" },
    }, JSON.stringify(query));
  }
});

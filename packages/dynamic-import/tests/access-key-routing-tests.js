"use strict";

const path = require("node:path");
const { startServer } = require("./access-key-test-server.js");

Tinytest.add("dynamic-import - server access key selects server modules", test => {
  const server = startServer(Assets.absoluteFilePath("server.js"));
  const response = server.post({ "a.js": 1 }, { key: server.key });

  test.equal(response.status, 200);
  test.equal(response.body, { "a.js": path.join("/app/server/dynamic", "a.js") });
});

Tinytest.add("dynamic-import - requests without a matching server key select browser modules", test => {
  const serverFile = Assets.absoluteFilePath("server.js");
  const server = startServer(serverFile);
  const otherKey = startServer(serverFile).key;

  for (const [description, query] of [
    ["missing key", {}],
    ["empty key", { key: "" }],
    ["another server's key", { key: otherKey }],
    ["truncated key", { key: server.key.slice(0, -1) }],
    ["array instead of a string", { key: [server.key] }],
  ]) {
    const response = server.post({ "a.js": 1 }, query);
    test.equal(response, {
      status: 200,
      body: { "a.js": path.join("/app/web.browser/dynamic", "a.js") },
    }, description);
  }
});

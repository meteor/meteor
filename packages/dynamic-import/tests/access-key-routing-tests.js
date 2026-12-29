"use strict";

const path = require("node:path");
const { startServer } = require("./access-key-test-server.js");

Tinytest.addAsync("dynamic-import - server access key selects server modules", async test => {
  const server = startServer(Assets.absoluteFilePath("server.js"));
  const response = await server.post({ "a.js": 1 }, { key: server.key });

  test.equal(response.status, 200);
  test.equal(response.body, { "a.js": path.join("/app/server/dynamic", "a.js") });
});

Tinytest.addAsync("dynamic-import - requests without a matching server key select browser modules", async test => {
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
    const response = await server.post({ "a.js": 1 }, query);
    test.equal(response, {
      status: 200,
      body: { "a.js": path.join("/app/web.browser/dynamic", "a.js") },
    }, description);
  }
});


Tinytest.addAsync("dynamic-import - before fetch receives validated module IDs before reading", async test => {
  const server = startServer(Assets.absoluteFilePath("server.js"));
  const calls = [];
  const registration = server.onBeforeFetch(async (request, _response, { moduleIds, platform }) => {
    await Promise.resolve();
    calls.push({ method: request.method, moduleIds: moduleIds.slice().sort(), platform });
    test.equal(server.reads.length, 0);
  });

  const response = await server.post({
    packages: { "example:tools": { "module.js": 1 } },
    imports: { "view.js": 1 },
  }, { key: server.key });

  test.equal(response.status, 200);
  test.equal(calls, [{
    method: "POST",
    moduleIds: ["/imports/view.js", "/packages/example_tools/module.js"],
    platform: "server",
  }]);
  test.equal(server.reads.length, 2);

  registration.stop();
  test.equal((await server.post({ "browser.js": 1 }, {})).status, 200);
  test.equal(calls.length, 1);
});

Tinytest.addAsync("dynamic-import - before fetch can stop delivery before any module read", async test => {
  const server = startServer(Assets.absoluteFilePath("server.js"));
  const calls = [];
  server.onBeforeFetch(() => { calls.push("first"); });
  server.onBeforeFetch(async (_request, response, { platform }) => {
    await Promise.resolve();
    test.equal(platform, "web.browser");
    calls.push("second");
    response.writeHead(403);
    response.end();
  });
  server.onBeforeFetch(() => { calls.push("third"); });

  test.equal((await server.post({ "module.js": 1 }, {})).status, 403);
  test.equal(calls, ["first", "second"]);
  test.equal(server.reads, []);
});

Tinytest.addAsync("dynamic-import - invalid batches skip before fetch and callback failures stop reads", async test => {
  const server = startServer(Assets.absoluteFilePath("server.js"));
  let calls = 0;
  server.onBeforeFetch(async () => {
    calls += 1;
    throw new Error("test callback failure");
  });

  test.equal((await server.post({ "module.js": 2 }, {})).status, 400);
  test.equal(calls, 0);
  test.equal((await server.post({ "module.js": 1 }, {})).status, 500);
  test.equal(calls, 1);
  test.equal(server.reads, []);
});

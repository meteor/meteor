const assert = require("node:assert/strict");
const net = require("node:net");
const findPort = require("../../../packages/test-in-console/find-port");

function listen(port = 0) {
  const server = net.createServer();
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

test("test port selection skips an occupied adjacent Mongo port", async () => {
  const candidate = await findPort();
  const mongo = await listen(candidate + 1);
  try {
    const selected = await findPort(candidate);
    assert.notEqual(selected, candidate);
    const selectedHttp = await listen(selected);
    try {
      const selectedMongo = await listen(selected + 1);
      await close(selectedMongo);
    } finally {
      await close(selectedHttp);
    }
  } finally {
    await close(mongo);
  }
});

test("test port selection skips an occupied HTTP port", async () => {
  const http = await listen();
  try {
    assert.notEqual(await findPort(http.address().port), http.address().port);
  } finally {
    await close(http);
  }
});

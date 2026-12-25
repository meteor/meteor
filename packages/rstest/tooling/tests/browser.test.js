const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { loadAppPlaywright, RstestBrowser } = require("../provider/browser.js");

test("project-owned Playwright resolves without coordinator dependency ownership", (t) => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), "meteor-rstest-browser-"));
  t.after(() => fs.rmSync(appDir, { recursive: true, force: true }));
  const playwrightDir = path.join(appDir, "node_modules/playwright");
  fs.mkdirSync(playwrightDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, "package.json"), "{}\n");
  fs.writeFileSync(
    path.join(playwrightDir, "package.json"),
    JSON.stringify({ name: "playwright", version: "0.0.0-test", main: "index.js" }),
  );
  fs.writeFileSync(path.join(playwrightDir, "index.js"), "module.exports = { local: true };");

  assert.deepEqual(loadAppPlaywright(appDir), { local: true });
});

test("missing project Playwright reports opt-in install guidance", (t) => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), "meteor-rstest-browser-"));
  t.after(() => fs.rmSync(appDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(appDir, "package.json"), "{}\n");

  assert.throws(
    () => loadAppPlaywright(appDir),
    (error) => {
      assert.equal(error.code, "METEOR_RSTEST_OPTIONAL_DEPENDENCY_MISSING");
      assert.match(error.message, /project-owned Playwright/);
      assert.match(error.message, /meteor npm install --save-dev playwright/);
      assert.match(error.message, /npx playwright install chromium/);
      return true;
    },
  );
});

function browserFixture({ navigate, startupTimeoutMs } = {}) {
  const calls = [];
  const listeners = {};
  const page = {
    on(event, handler) {
      listeners[event] = handler;
      calls.push(["on", event]);
    },
    async exposeFunction(name, handler) {
      listeners[name] = handler;
    },
    async goto(url, options) {
      calls.push(["goto", url, options]);
      if (navigate) navigate(listeners);
      else listeners.__METEOR_RSTEST_READY__();
    },
  };
  const context = {
    async addInitScript(_callback, value) {
      calls.push(["addInitScript", value]);
    },
    async newPage() {
      calls.push(["newPage"]);
      return page;
    },
    async close() {
      calls.push(["closeContext"]);
    },
  };
  const browser = {
    async newContext() {
      calls.push(["newContext"]);
      return context;
    },
    async close() {
      calls.push(["closeBrowser"]);
    },
  };
  const integration = new RstestBrowser({
    appDir: "/app",
    url: "http://localhost:3100",
    browser: "chromium",
    token: "browser-token",
    startupTimeoutMs,
    log() {},
    loadPlaywright: () => ({
      chromium: {
        async launch(options) {
          calls.push(["launch", options]);
          return browser;
        },
      },
    }),
  });

  return { calls, integration };
}

test("the browser reports the first startup exception before the host result deadline", async () => {
  const { integration } = browserFixture({
    navigate({ pageerror }) {
      pageerror(new Error("broken client entry"));
      pageerror(new Error("missing imports"));
    },
  });
  await assert.rejects(integration.start(), /broken client entry/);
  await integration.stop();
});

test("a silent browser fails if the client bundle never registers", async () => {
  const { integration } = browserFixture({ navigate() {}, startupTimeoutMs: 10 });
  await assert.rejects(integration.start(), /runtime did not start/);
  await integration.stop();
});

test("Meteor Rstest browser opens app with app-local Playwright and closes once", async () => {
  const { calls, integration } = browserFixture();
  await integration.start();
  await integration.stop();
  await integration.stop();

  assert.deepEqual(calls, [
    ["launch", { headless: true }],
    ["newContext"],
    ["addInitScript", "browser-token"],
    ["newPage"],
    ["on", "console"],
    ["on", "pageerror"],
    ["goto", "http://localhost:3100", { waitUntil: "domcontentloaded" }],
    ["closeContext"],
    ["closeBrowser"],
  ]);
});

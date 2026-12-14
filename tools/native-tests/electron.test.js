const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const execa = require("execa");
const { _electron } = require("playwright-core");
const { buildElectronApp } = require("./scripts/build-app");

async function loopbackPort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await server[Symbol.asyncDispose]();
  return port;
}

async function waitForMeteorWindow(app) {
  const deadline = Date.now() + 30000;
  const child = app.process();
  const observedUrls = new Set();
  while (Date.now() < deadline) {
    // Capawesome opens and closes a separate splash window during startup.
    for (const window of app.windows()) {
      const url = window.url();
      if (!window.isClosed() && url.startsWith("capacitor-electron://")) return window;
      observedUrls.add(url);
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      assert.fail(`Electron exited before loading Meteor: ${child.signalCode ?? child.exitCode}`);
    }
    await delay(100);
  }
  assert.fail(`Electron did not load a Meteor window. Observed URLs: ${[...observedUrls].join(", ") || "none"}`);
}

test("packaged Electron installs a Meteor update and reopens it offline", async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "meteor-electron-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const port = await loopbackPort();
  const url = `http://127.0.0.1:${port}`;
  const { bundle, executablePath } = await buildElectronApp(workDir, url);

  async function launch(check) {
    const app = await _electron.launch({
      executablePath,
      cwd: path.dirname(executablePath),
      args: [`--user-data-dir=${path.join(workDir, "profile")}`],
      chromiumSandbox: true,
    });
    try {
      const page = await waitForMeteorWindow(app);
      page.setDefaultTimeout(30000);
      page.on("pageerror", error => console.error(error));
      await page.getByText("App plugin ready: com.meteor.capacitortests").waitFor();
      await page.getByText("Meteor.isCapacitor true").waitFor();
      assert.equal(new URL(page.url()).protocol, "capacitor-electron:");
      await check(page, app);
    } finally {
      await app.close();
    }
  }

  await launch(async (page, app) => {
    const window = await app.browserWindow(page);
    const prefs = await window.evaluate(win => {
      const { sandbox, contextIsolation, nodeIntegration } = win.webContents.getLastWebPreferences();
      return { sandbox, contextIsolation, nodeIntegration };
    });
    assert.deepEqual(prefs, { sandbox: true, contextIsolation: true, nodeIntegration: false });
    assert.equal(await page.evaluate(() => Meteor.settings.public?.revision), undefined);

    // A public setting changes the advertised client version without a second build.
    const backend = execa(path.resolve(__dirname, "../../dev_bundle/bin/node"), ["main.js"], {
      cwd: bundle, stdio: "inherit", reject: false,
      env: {
        BIND_IP: "127.0.0.1", PORT: String(port), ROOT_URL: url,
        METEOR_SETTINGS: JSON.stringify({ public: { revision: "updated" } }),
      },
    });
    try {
      await page.waitForFunction(() => window.Meteor?.settings?.public?.revision === "updated");
      await page.getByText("DDP verified").waitFor();
    } finally {
      backend.kill();
      await backend;
    }
  });

  await launch(async (page) => {
    assert.equal(await page.evaluate(() => Meteor.status().connected), false);
    assert.equal(await page.evaluate(() => Meteor.settings.public.revision), "updated");
    await page.getByText("Style preserved").waitFor();
  });
});

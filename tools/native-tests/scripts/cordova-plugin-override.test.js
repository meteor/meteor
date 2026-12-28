const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const fs = require("fs-extra");

const {
  configureLocalMeteorWebappPlugin,
  verifyReleasePlugins,
} = require("./cordova-plugin-override");

test("replaces registry plugin entry with encoded local checkout URL", async (t) => {
  const appDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "cordova-plugin-override-test-")
  );
  t.after(() => fs.remove(appDir));
  const pluginDir = path.join(appDir, "plugin checkout #100%");

  const pluginsFile = path.join(appDir, ".meteor", "cordova-plugins");
  await fs.outputFile(
    pluginsFile,
    [
      "cordova-plugin-device@2.1.0",
      "cordova-plugin-meteor-webapp@2.0.4",
      "",
    ].join("\n"),
    "utf8"
  );

  await configureLocalMeteorWebappPlugin({
    appDir,
    pluginDir,
  });

  const entries = (await fs.readFile(pluginsFile, "utf8"))
    .trim()
    .split("\n");
  assert.deepEqual(entries.slice(0, 1), ["cordova-plugin-device@2.1.0"]);
  assert.equal(
    entries[1],
    `cordova-plugin-meteor-webapp@${pathToFileURL(pluginDir).href}`
  );
});

test("release smoke tests require the published WebApp and InAppBrowser plugins", async (t) => {
  const pluginsDir = await fs.mkdtemp(path.join(os.tmpdir(), "cordova-registry-"));
  t.after(() => fs.remove(pluginsDir));
  const webapp = "cordova-plugin-meteor-webapp";
  const browser = "cordova-plugin-inappbrowser";
  const webappVersion = "1.2.3-beta.0";
  const fetchFile = path.join(pluginsDir, "fetch.json");
  const fetched = {};
  for (const [id, version] of [[webapp, webappVersion], [browser, "4.5.6"]]) {
    fetched[id] = { source: { type: "registry", id: `${id}@${version}` } };
    await fs.outputJson(path.join(pluginsDir, id, "package.json"), { version });
  }
  await fs.writeJson(fetchFile, fetched);

  const check = () => verifyReleasePlugins({ pluginsDir, webappVersion });
  await check();
  await assert.rejects(
    verifyReleasePlugins({ pluginsDir, webappVersion: "1.2.4" }),
    /Expected cordova-plugin-meteor-webapp@1\.2\.4/
  );
  await fs.writeJson(path.join(pluginsDir, browser, "package.json"), { version: "4.5.5" });
  await assert.rejects(check(), /installed 4\.5\.5/);
  fetched[webapp].source = { type: "local", path: "../checkout" };
  await fs.writeJson(fetchFile, fetched);
  await assert.rejects(check(), /install cordova-plugin-meteor-webapp from npm/);
});

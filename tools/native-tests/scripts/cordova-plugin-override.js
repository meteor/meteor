const path = require("node:path");
const { pathToFileURL } = require("node:url");
const fs = require("fs-extra");

const PLUGIN_ID = "cordova-plugin-meteor-webapp";

async function configureLocalMeteorWebappPlugin({ appDir, pluginDir }) {
  const pluginsFile = path.join(appDir, ".meteor", "cordova-plugins");
  let content = "";

  try {
    content = await fs.readFile(pluginsFile, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }

  const entries = content
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((entry) => !entry.startsWith(`${PLUGIN_ID}@`));

  entries.push(`${PLUGIN_ID}@${pathToFileURL(path.resolve(pluginDir)).href}`);
  await fs.outputFile(pluginsFile, `${entries.join("\n")}\n`, "utf8");
}

async function verifyReleasePlugins({ pluginsDir, webappVersion }) {
  const fetched = await fs.readJson(path.join(pluginsDir, "fetch.json"));
  for (const id of [PLUGIN_ID, "cordova-plugin-inappbrowser"]) {
    const source = fetched[id]?.source;
    if (source?.type !== "registry") {
      throw new Error(`Expected Cordova to install ${id} from npm`);
    }

    const { version } = await fs.readJson(path.join(pluginsDir, id, "package.json"));
    const expected = id === PLUGIN_ID ? webappVersion : version;
    if (version !== expected || source.id !== `${id}@${expected}`) {
      throw new Error(`Expected ${id}@${expected}, fetched ${source.id}, installed ${version}`);
    }
    console.log(`Cordova installed ${source.id} from npm`);
  }
}

module.exports = { configureLocalMeteorWebappPlugin, verifyReleasePlugins };

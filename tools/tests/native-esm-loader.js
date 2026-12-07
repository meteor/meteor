const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const selftest = require("../tool-testing/selftest.js");

selftest.define("runtime loads native ESM and Reify modules together", function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meteor-native-esm-"));
  try {
    const pkg = path.join(dir, "node_modules", "esm-only");
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({
      type: "module",
      exports: { import: "./index.js" },
    }));
    fs.writeFileSync(path.join(pkg, "index.js"), "export const scope = typeof module;");
    fs.writeFileSync(path.join(dir, "bridge.mjs"), 'export { scope } from "esm-only";');
    fs.writeFileSync(path.join(dir, "legacy.cjs"), [
      "if (true) {",
      '  import { basename } from "node:path";',
      '  module.exports = basename("/meteor");',
      "}",
    ].join("\n"));
    const runtime = require.resolve("../static-assets/server/runtime.js");
    const probe = path.join(dir, "probe.cjs");
    fs.writeFileSync(probe, [
      "require(process.argv[2])({ cachePath: process.argv[3] });",
      'console.log(require("./bridge.mjs").scope, require("./legacy.cjs"));',
    ].join("\n"));

    const cache = path.join(dir, "cache");
    for (const args of [[], [cache], [cache]]) {
      const result = execFileSync(process.execPath, [probe, runtime, ...args], { encoding: "utf8" });
      assert.strictEqual(result.trim(), "undefined meteor");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

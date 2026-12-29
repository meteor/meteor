const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const repoRoot = path.resolve(__dirname, "..");

describe("dev_bundle tool dependency manifest", () => {
  test("excludes compiled C/C++ addons while keeping prebuilt @parcel/watcher", () => {
    const raw = execFileSync(
      process.execPath,
      [path.join(repoRoot, "scripts", "dev-bundle-tool-package.js")],
      { encoding: "utf8" }
    );
    const manifest = JSON.parse(raw);

    expect(manifest.dependencies).toBeDefined();
    expect(manifest.dependencies).not.toHaveProperty("kexec");
    expect(manifest.dependencies).not.toHaveProperty("sqlite3");
    expect(manifest.dependencies).not.toHaveProperty("pathwatcher");
    expect(manifest.dependencies).not.toHaveProperty("vscode-nsfw");
    expect(manifest.dependencies["@parcel/watcher"]).toBe("2.5.6");
  });

  test("generate-dev-bundle.sh removes stale sqlite3/deps cleanup", () => {
    const script = fs.readFileSync(
      path.join(repoRoot, "scripts", "generate-dev-bundle.sh"),
      "utf8"
    );
    expect(script).not.toContain("delete sqlite3/deps");
  });
});

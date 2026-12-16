const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
  parseAllowlistedRoots,
  collectLintableFiles,
  splitCliArgs,
} = require("./run-oxlint");

const repoRoot = path.resolve(__dirname, "..");
const runOxlintScript = path.join(repoRoot, "scripts", "run-oxlint.js");
const repoOxlintBin = path.join(
  repoRoot,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "oxlint.cmd" : "oxlint",
);

describe("scripts/run-oxlint", () => {
  const tempDirs = [];

  function makeTempDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meteor-oxlint-runner-"));
    tempDirs.push(dir);
    return dir;
  }

  function writeFile(filePath, content) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, "utf8");
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
  });

  test("parseAllowlistedRoots extracts negated paths and skips comments and ignores", () => {
    const dir = makeTempDir();
    const ignoreFile = path.join(dir, ".oxlintignore");
    writeFile(
      ignoreFile,
      [
        "# comment",
        "packages/*",
        "!packages/base64/",
        "!packages/non-core/xmlbuilder/",
        "tools/",
        "  !tools/packaging/npm-release.ts  ",
        "",
      ].join("\n"),
    );

    expect(parseAllowlistedRoots(ignoreFile)).toEqual([
      "packages/base64",
      "packages/non-core/xmlbuilder",
      "tools/packaging/npm-release.ts",
    ]);
  });

  test("collectLintableFiles skips node_modules, .npm, .build*, and *.docs.js", () => {
    const dir = makeTempDir();
    writeFile(path.join(dir, "packages/demo/ok.js"), "export const a = 1;\n");
    writeFile(
      path.join(dir, "packages/demo/types.ts"),
      "export const b = 2;\n",
    );
    writeFile(
      path.join(dir, "packages/demo/api.docs.js"),
      "export const doc = 1;\n",
    );
    writeFile(
      path.join(dir, "packages/demo/node_modules/x/index.js"),
      "var bad = 1;\n",
    );
    writeFile(
      path.join(dir, "packages/demo/.npm/package/index.js"),
      "var bad = 2;\n",
    );
    writeFile(
      path.join(dir, "packages/demo/.build.os/out.js"),
      "var bad = 3;\n",
    );
    writeFile(path.join(dir, "packages/demo/README.md"), "# docs\n");

    expect(collectLintableFiles(dir, ["packages/demo"])).toEqual([
      "packages/demo/ok.js",
      "packages/demo/types.ts",
    ]);
  });

  test("splitCliArgs separates flags with values from positional paths", () => {
    expect(
      splitCliArgs(["--fix", "--threads", "2", "packages/base64", "tools/a.ts"]),
    ).toEqual({
      flags: ["--fix", "--threads", "2"],
      positional: ["packages/base64", "tools/a.ts"],
    });
  });

  test("lints files and catches violations even when a parent .gitignore ignores child/*", () => {
    const outer = makeTempDir();
    writeFile(path.join(outer, ".git/HEAD"), "ref: refs/heads/main\n");
    writeFile(path.join(outer, ".gitignore"), "*\nchild/\n");

    const child = path.join(outer, "child");
    writeFile(path.join(child, ".git/HEAD"), "ref: refs/heads/main\n");
    writeFile(
      path.join(child, ".oxlintrc.json"),
      JSON.stringify({ rules: { "no-var": "error" } }),
    );
    writeFile(
      path.join(child, ".oxlintignore"),
      "packages/*\n!packages/demo/\n",
    );
    writeFile(path.join(child, "packages/demo/clean.js"), "const ok = 1;\n");

    const env = { ...process.env, OXLINT_BIN: repoOxlintBin };
    const cleanRun = spawnSync(process.execPath, [runOxlintScript], {
      cwd: child,
      env,
      encoding: "utf8",
    });

    expect(cleanRun.status).toBe(0);
    expect(`${cleanRun.stdout}${cleanRun.stderr}`).toContain("on 1 file");

    writeFile(path.join(child, "packages/demo/bad.js"), "var oops = 1;\n");
    const dirtyRun = spawnSync(process.execPath, [runOxlintScript], {
      cwd: child,
      env,
      encoding: "utf8",
    });

    expect(dirtyRun.status).toBe(1);
    expect(`${dirtyRun.stdout}${dirtyRun.stderr}`).toContain("eslint(no-var)");
  });
});

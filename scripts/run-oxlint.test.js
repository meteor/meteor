const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
  parseAllowlistedRoots,
  collectLintableFiles,
  splitCliArgs,
  runOxlint,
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

  test("ignores symlinks whose realpath escapes the repository root", () => {
    const outside = makeTempDir();
    const repo = makeTempDir();
    const escapedFile = path.join(outside, "secret.js");
    writeFile(escapedFile, "const secret = 1;\n");
    writeFile(path.join(repo, "packages/demo/inside.js"), "const ok = 1;\n");
    fs.symlinkSync(escapedFile, path.join(repo, "packages/demo/escape.js"));

    expect(collectLintableFiles(repo, ["packages/demo"])).toEqual([
      "packages/demo/inside.js",
    ]);
  });

  test("spawns without shell=true even for filenames containing spaces or metacharacters", () => {
    const repo = makeTempDir();
    writeFile(
      path.join(repo, ".oxlintignore"),
      "packages/*\n!packages/demo/\n",
    );
    writeFile(
      path.join(repo, "packages/demo/file with spaces & echo.js"),
      "const ok = 1;\n",
    );

    const calls = [];
    const status = runOxlint([], {
      repoRoot: repo,
      spawnSync(command, args, opts) {
        calls.push({ command, args, opts });
        return { status: 0 };
      },
    });

    expect(status).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0].opts.shell).toBe(false);
    expect(calls[0].args).toContain(
      "packages/demo/file with spaces & echo.js",
    );
  });

  test("splitCliArgs separates flags with values from positional paths", () => {
    expect(
      splitCliArgs(["--fix", "--threads", "2", "packages/base64", "tools/a.ts"]),
    ).toEqual({
      flags: ["--fix", "--threads", "2"],
      positional: ["packages/base64", "tools/a.ts"],
    });
  });

  test("passes explicit allowlisted files and enforces ignore rules under a parent .gitignore", () => {
    const outer = makeTempDir();
    writeFile(path.join(outer, ".git/HEAD"), "ref: refs/heads/main\n");
    writeFile(path.join(outer, ".gitignore"), "*\nchild/\n");

    const child = path.join(outer, "child");
    writeFile(path.join(child, ".git/HEAD"), "ref: refs/heads/main\n");
    writeFile(
      path.join(child, ".oxlintignore"),
      "packages/*\n!packages/demo/\n",
    );
    writeFile(path.join(child, "packages/demo/clean.js"), "const ok = 1;\n");

    const fakeOxlint = path.join(outer, "fake-oxlint.js");
    writeFile(
      fakeOxlint,
      [
        `#!${process.execPath}`,
        'const fs = require("node:fs");',
        "const args = process.argv.slice(2);",
        'const files = args.filter((a, i) => !a.startsWith("-") && args[i - 1] !== "--ignore-path");',
        'const bad = files.filter((f) => fs.readFileSync(f, "utf8").includes("var "));',
        'console.log(JSON.stringify({ args, files }));',
        "if (bad.length > 0) {",
        '  console.error(`eslint(no-var): ${bad.join(", ")}`);',
        "  process.exit(1);",
        "}",
        'console.log(`Finished on ${files.length} file`);',
      ].join("\n"),
    );
    fs.chmodSync(fakeOxlint, 0o755);

    const env = { ...process.env, OXLINT_BIN: fakeOxlint };
    const cleanRun = spawnSync(process.execPath, [runOxlintScript], {
      cwd: child,
      env,
      encoding: "utf8",
    });

    expect(cleanRun.status).toBe(0);
    expect(`${cleanRun.stdout}${cleanRun.stderr}`).toContain(
      "packages/demo/clean.js",
    );

    writeFile(path.join(child, "packages/demo/bad.js"), "var oops = 1;\n");
    const dirtyRun = spawnSync(process.execPath, [runOxlintScript], {
      cwd: child,
      env,
      encoding: "utf8",
    });

    expect(dirtyRun.status).toBe(1);
    expect(`${dirtyRun.stdout}${dirtyRun.stderr}`).toContain("eslint(no-var)");
  });

  const runRealOxlintTest = fs.existsSync(repoOxlintBin) ? test : test.skip;
  runRealOxlintTest(
    "lints files with real oxlint binary even when a parent .gitignore ignores child/*",
    () => {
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
      expect(`${dirtyRun.stdout}${dirtyRun.stderr}`).toContain(
        "eslint(no-var)",
      );
    },
  );
});

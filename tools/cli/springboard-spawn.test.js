const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  FORWARDED_SIGNALS,
  spawnSpringboardProcess,
} = require("./springboard-spawn");

describe("spawnSpringboardProcess", () => {
  const tempDirs = [];

  function makeTempDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meteor-springboard-test-"));
    tempDirs.push(dir);
    return dir;
  }

  function listenerCounts() {
    return Object.fromEntries(
      FORWARDED_SIGNALS.map((sig) => [sig, process.listenerCount(sig)])
    );
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("preserves exit code 0 and non-zero exit codes", async () => {
    const ok = await spawnSpringboardProcess(
      process.execPath,
      ["-e", "process.exit(0)"],
      { isWindows: false, stdio: "ignore" }
    );
    expect(ok).toEqual({ code: 0, signal: null });

    const fail = await spawnSpringboardProcess(
      process.execPath,
      ["-e", "process.exit(42)"],
      { isWindows: false, stdio: "ignore" }
    );
    expect(fail).toEqual({ code: 42, signal: null });
  });

  test("preserves arguments with spaces and shell metacharacters without shell expansion", async () => {
    const dir = makeTempDir();
    const outFile = path.join(dir, "argv.json");
    const rawArgs = ["two words", "$HOME", "a; echo nope", "quote'd\"arg"];

    const res = await spawnSpringboardProcess(
      process.execPath,
      [
        "-e",
        "require('fs').writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)))",
        outFile,
        ...rawArgs,
      ],
      { isWindows: false, stdio: "ignore" }
    );

    expect(res).toEqual({ code: 0, signal: null });
    expect(JSON.parse(fs.readFileSync(outFile, "utf8"))).toEqual(rawArgs);
  });

  test("forwards SIGTERM to child process and removes signal listeners on exit", async () => {
    const beforeCounts = listenerCounts();
    const beforeTermListeners = new Set(process.listeners("SIGTERM"));
    const dir = makeTempDir();
    const readyFile = path.join(dir, "ready");
    const handledFile = path.join(dir, "handled");

    const promise = spawnSpringboardProcess(
      process.execPath,
      [
        "-e",
        [
          "const fs = require('fs');",
          "process.on('SIGTERM', () => {",
          "  fs.writeFileSync(process.argv[2], 'sigterm');",
          "  process.exit(0);",
          "});",
          "fs.writeFileSync(process.argv[1], 'ready');",
          "setInterval(() => {}, 1000);",
        ].join("\n"),
        readyFile,
        handledFile,
      ],
      { isWindows: false, stdio: "ignore" }
    );

    const addedTermListeners = process
      .listeners("SIGTERM")
      .filter((fn) => !beforeTermListeners.has(fn));
    expect(addedTermListeners).toHaveLength(1);

    const deadline = Date.now() + 5000;
    while (!fs.existsSync(readyFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(fs.existsSync(readyFile)).toBe(true);

    addedTermListeners[0]("SIGTERM");

    const result = await promise;
    expect(result).toEqual({ code: 0, signal: null });
    expect(fs.readFileSync(handledFile, "utf8")).toBe("sigterm");
    expect(listenerCounts()).toEqual(beforeCounts);
  });

  test("rejects with ENOENT on missing executable and cleans up signal listeners", async () => {
    const beforeCounts = listenerCounts();
    await expect(
      spawnSpringboardProcess("/nonexistent/meteor-binary-does-not-exist", [], {
        isWindows: false,
        stdio: "ignore",
      })
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(listenerCounts()).toEqual(beforeCounts);
  });

  test("quotes Windows .cmd/.bat targets through cmd.exe with shell=false and spawns .exe directly", () => {
    const calls = [];
    const fakeSpawn = (command, args, opts) => {
      calls.push({ command, args, opts });
      return {
        kill: jest.fn(),
        once(event, cb) {
          if (event === "exit") {
            setImmediate(() => cb(0, null));
          }
        },
      };
    };

    return Promise.all([
      spawnSpringboardProcess(
        "C:\\Program Files\\Meteor\\meteor.bat",
        ["two words", "& calc"],
        { isWindows: true, env: { ComSpec: "C:\\Windows\\cmd.exe" }, spawn: fakeSpawn }
      ),
      spawnSpringboardProcess(
        "C:\\Program Files\\Meteor\\node.exe",
        ["--version"],
        { isWindows: true, spawn: fakeSpawn }
      ),
    ]).then(() => {
      expect(calls[0].command).toBe("C:\\Windows\\cmd.exe");
      expect(calls[0].opts.shell).toBe(false);
      expect(calls[0].opts.windowsVerbatimArguments).toBe(true);
      expect(calls[0].args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
      expect(calls[0].args[3]).toContain('"two words"');
      expect(calls[0].args[3]).toContain('"& calc"');

      expect(calls[1].command).toBe("C:\\Program Files\\Meteor\\node.exe");
      expect(calls[1].args).toEqual(["--version"]);
      expect(calls[1].opts.shell).toBe(false);
    });
  });

  if (process.platform !== "win32") {
    test("re-delivers termination signal cleanly even when process listeners exist", () => {
      const { spawnSync } = require("node:child_process");
      const helperPath = path.resolve(__dirname, "springboard-spawn.js");
      const res = spawnSync(
        process.execPath,
        [
          "-e",
          [
            `const { exitWithSpringboardResult } = require(${JSON.stringify(helperPath)});`,
            "process.on('SIGTERM', () => {});",
            "exitWithSpringboardResult({ code: null, signal: 'SIGTERM' });",
          ].join("\n"),
        ],
        { timeout: 5000 }
      );
      expect(res.signal).toBe("SIGTERM");
    });
  }
});

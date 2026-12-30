const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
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

// The default launcher exits shortly after SIGTERM. This one starts a child
// while it shuts down, the way Meteor can start an npm install, and the child
// keeps writing into the checkout after the launcher has exited.
const orphaningShutdown = `
  require('node:child_process').spawn(process.execPath, ['-e', \`
    require('node:fs').writeFileSync('orphan.pid', String(process.pid));
    setInterval(() => require('node:fs').appendFileSync('orphan.log', 'x'), 20);
  \`], { stdio: 'ignore' }).unref();
  setTimeout(() => process.exit(0), 300);
`;

for (const [exitCode, shutdown, packages] of [
  [0, null, ["ddp-client"]],
  [7, null, []],
  [0, orphaningShutdown, ["ddp-server"]],
]) {
  test(
    `package runner drains output and stops ${shutdown ? "every process its launcher started" : "its launcher"} after driver exit ${exitCode}`,
    {
      timeout: 20000,
    },
    async (t) => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "meteor-console-runner-"));
      let runner;
      let launcherPid;
      let orphanPid;
      try {
        const driverDir = path.join(root, "packages/test-in-console");
        const nodeDir = path.join(root, "dev_bundle/bin");
        const puppeteerDir = path.join(root, "dev_bundle/lib/node_modules/puppeteer");
        await Promise.all(
          [driverDir, nodeDir, puppeteerDir].map((dir) => fs.mkdir(dir, { recursive: true })),
        );
        const sourceDir = path.resolve(__dirname, "../../../packages/test-in-console");
        for (const file of ["run.sh", "find-port.js"]) {
          await fs.copyFile(path.join(sourceDir, file), path.join(driverDir, file));
        }
        await fs.symlink(process.execPath, path.join(nodeDir, "node"));
        // Satisfy browser preflight without downloading or launching a browser.
        // The real shell runner still starts and stops a real server process.
        await fs.writeFile(
          path.join(puppeteerDir, "package.json"),
          JSON.stringify({
            version: "25.9.0",
            main: "index.js",
          }),
        );
        await fs.writeFile(
          path.join(puppeteerDir, "index.js"),
          "exports.executablePath = () => process.execPath;\n",
        );
        await fs.writeFile(
          path.join(root, "meteor"),
          `#!/usr/bin/env node
if (process.argv[2] === '--version') process.exit(0);
require('node:fs').writeFileSync('launcher.pid', String(process.pid));
require('node:fs').writeFileSync('launcher.args', JSON.stringify(process.argv.slice(2)));
const port = Number(process.argv[process.argv.indexOf('-p') + 1]);
const server = require('node:http').createServer((_req, res) => res.end('ready'));
server.listen(port, '127.0.0.1', () => {
  console.log('test-in-console listening');
});
const logging = setInterval(() => console.log('output after readiness'), 20);
process.once('SIGTERM', () => {
  clearInterval(logging);
  ${
    shutdown ||
    `server.close(() => setTimeout(() => {
    console.log('launcher shutdown complete');
    process.exit(0);
  }, 100));`
  }
});
`,
          { mode: 0o755 },
        );
        await fs.writeFile(
          path.join(driverDir, "puppeteer_runner.js"),
          `
fetch(process.env.URL).then(async response => {
  if (await response.text() !== 'ready') process.exit(99);
  setTimeout(() => process.exit(${exitCode}), 100);
}).catch(() => process.exit(98));
`,
        );

        runner = spawn("bash", [path.join(driverDir, "run.sh"), ...packages], {
          cwd: root,
          env: {
            ...process.env,
            PATH: `${nodeDir}:${process.env.PATH}`,
            TMPDIR: root,
            TEST_PORT: "",
          },
          stdio: ["ignore", "pipe", "pipe"],
          signal: t.signal,
        });
        let output = "";
        runner.stdout.on("data", (data) => {
          output += data;
        });
        runner.stderr.on("data", (data) => {
          output += data;
        });
        const result = await new Promise((resolve, reject) => {
          runner.once("error", reject);
          runner.once("close", (code, signal) => resolve({ code, signal }));
        });
        launcherPid = Number(await fs.readFile(path.join(root, "launcher.pid"), "utf8"));
        assert.deepEqual(result, { code: exitCode, signal: null }, output);
        const args = JSON.parse(await fs.readFile(path.join(root, "launcher.args"), "utf8"));
        assert.ok(args.includes("--once"), "the console runner must disable file watching");
        assert.match(output, /output after readiness/);
        if (!shutdown) assert.match(output, /launcher shutdown complete/);
        assert.doesNotMatch(output, /EPIPE/);
        assert.throws(() => process.kill(launcherPid, 0), { code: "ESRCH" });
        if (shutdown) {
          const logSize = () =>
            fs.stat(path.join(root, "orphan.log")).then((s) => s.size, () => 0);
          const before = await logSize();
          await new Promise((resolve) => setTimeout(resolve, 200));
          assert.equal(await logSize(), before, "a process the launcher started outlived the runner");
        }
      } finally {
        orphanPid = Number(await fs.readFile(path.join(root, "orphan.pid"), "utf8").catch(() => 0));
        if (orphanPid) {
          try {
            process.kill(orphanPid, "SIGKILL");
          } catch {}
        }
        // Also clean up the fixture when testing an older, leaking runner.
        if (!launcherPid) {
          launcherPid = Number(
            await fs.readFile(path.join(root, "launcher.pid"), "utf8").catch(() => 0),
          );
        }
        if (launcherPid) {
          try {
            process.kill(launcherPid, "SIGKILL");
          } catch {}
        }
        if (runner && runner.exitCode === null) runner.kill("SIGKILL");
        await fs.rm(root, { recursive: true, force: true });
      }
    },
  );
}

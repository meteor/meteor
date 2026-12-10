import selftest from '../tool-testing/selftest.js';
import files from '../fs/files';
import { installNpmModule } from '../isobuild/meteor-npm.js';
import * as meteorNpm from '../isobuild/meteor-npm.js';
import buildmessage from '../utils/buildmessage.js';

const Sandbox = selftest.Sandbox;

const MONGO_LISTENING =
  { stdout: " [initandlisten] waiting for connections on port" };

selftest.define("npm - restore a native package from a compact shrinkwrap", ["net"], async () => {
  const dir = files.mkdtemp();
  const modules = files.pathJoin(dir, "node_modules");
  try {
    files.copyFile(
      files.pathJoin(files.convertToStandardPath(__dirname), "npm-shrinkwrap", "bcrypt.json"),
      files.pathJoin(dir, "npm-shrinkwrap.json"),
    );
    files.mkdir(modules);
    files.writeFile(files.pathJoin(modules, ".node_version"), "v0.0.*\n");

    const restore = async () => {
      const messages = await buildmessage.capture({ title: "restore bcrypt" }, async () => {
        await meteorNpm.updateDependencies("npm-test", dir, { bcrypt: "6.0.0" }, true);
      });
      await selftest.expectEqual(messages.formatMessages(), "");
      return JSON.parse(files.readFile(files.pathJoin(dir, "npm-shrinkwrap.json")));
    };
    const migrated = await restore();
    selftest.expectTrue(!!migrated.npmLockfile);
    await selftest.expectEqual(migrated.npmLockfile.lockfileVersion, 3);
    const packages = migrated.npmLockfile.packages;
    selftest.expectTrue(packages["node_modules/bcrypt"].hasInstallScript);
    selftest.expectTrue(!!packages["node_modules/node-gyp-build"].bin["node-gyp-build"]);

    files.rm_recursive(modules);
    const restored = await restore();
    await selftest.expectEqual(restored.npmLockfile, migrated.npmLockfile);
    const executable = process.platform === "win32" ? "node-gyp-build.cmd" : "node-gyp-build";
    selftest.expectTrue(files.exists(files.pathJoin(modules, ".bin", executable)));
    const pinned = JSON.parse(files.readFile(files.pathJoin(modules, "node-addon-api", "package.json")));
    await selftest.expectEqual(pinned.version, "8.3.0");
    // Load the addon in a child so Windows can remove the DLL during cleanup.
    require("child_process").execFileSync(process.execPath, ["-e", [
      'const bcrypt = require("bcrypt");',
      'require("assert")(bcrypt.compareSync("meteor", bcrypt.hashSync("meteor", 4)));',
    ].join("\n")], { cwd: files.convertToOSPath(dir) });
  } finally {
    files.rm_recursive(dir);
  }
});

selftest.define("npm - reuse npm's complete package lock", ["net"], async () => {
  const tmp = files.mkdtemp();
  const dir = files.pathJoin(tmp, "package");
  const lockPath = files.pathJoin(dir, "npm-shrinkwrap.json");
  const install = async () => {
    const messages = await buildmessage.capture({ title: "install chokidar" }, async () => {
      await meteorNpm.updateDependencies("npm-test", dir, { chokidar: "3.6.0" }, true);
    });
    await selftest.expectEqual(messages.formatMessages(), "");
    return JSON.parse(files.readFile(lockPath));
  };
  try {
    const cache = await install();
    const packages = cache.npmLockfile.packages;
    // This entry belongs in the committed lock even on Windows and Linux.
    await selftest.expectEqual(packages["node_modules/fsevents"].os, ["darwin"]);
    selftest.expectTrue(packages["node_modules/fsevents"].optional);

    // Change only the native lock. The old installation and the compact
    // compatibility index still describe the previously selected version.
    const pin = packages["node_modules/is-glob"];
    selftest.expectTrue(pin.version !== "4.0.1");
    Object.assign(pin, {
      version: "4.0.1",
      resolved: "https://registry.npmjs.org/is-glob/-/is-glob-4.0.1.tgz",
      integrity: "sha512-5G0tKtBTFImOqDnLB2hG6Bp2qcKEFduo4tZu9MT/H6NQv/ghhy30o55ufafxJ/LdH79LLs2Kfrn85TLKyA7BUg==",
    });
    files.writeFile(lockPath, JSON.stringify(cache));
    const restored = await install();
    const installed = files.pathJoin(dir, "node_modules", "is-glob", "package.json");
    await selftest.expectEqual(JSON.parse(files.readFile(installed)).version, "4.0.1");
    await selftest.expectEqual(restored.dependencies["is-glob"].version, "4.0.1");
    await selftest.expectEqual(restored.npmLockfile.packages["node_modules/fsevents"],
      packages["node_modules/fsevents"]);
  } finally {
    files.rm_recursive(tmp);
  }
});

selftest.define("npm", ["net"], async () => {
  const s = new Sandbox({ fakeMongo: true });
  await s.init();

  let run;

  await s.createApp("npmtestapp", "npmtest", { dontPrepareApp: true });
  s.cd("npmtestapp");

  // Ensure that we don't lose the executable bits of npm modules.
  // Regression test for https://github.com/meteor/meteor/pull/1808
  // Before this fix, the module would work on the first execution but not on a
  // subsequent one.
  for (const i of [1,2]) {
    run = s.run("--once", "--raw-logs");
    await run.tellMongo(MONGO_LISTENING);
    if (i === 1) {
      run.waitSecs(30);
      // use match instead of read because on a built release we can
      // also get an update message here.
      await run.match(
          "npm-test: updating npm dependencies -- meteor-test-executable...\n");
    }
    run.waitSecs(15);
    await run.match("null; From shell script\n");
    await run.expectExit(0);
  }
});

async function testThatNpmInstallThrows(name, version, regexMatcher) {
  const tmpDir = files.convertToOSPath(files.mkdtemp());
  let didThrow = false;
  try {
    await installNpmModule(name, version, tmpDir);
  } catch (err) {
    didThrow = true;
    selftest.expectTrue(regexMatcher.test(err.message));
  }
  selftest.expectTrue(didThrow);
}

selftest.define("npm - install - messages - error installing package", ["net"], () => {
  // the 'error-prone' npm intentionally errors in the preinstall script.
  return testThatNpmInstallThrows("error-prone", "1.0.0",
    /couldn't install npm package error-prone@1.0.0/);
});

selftest.define("npm - install - messages - npm doesn't exist", ["net"], () => {
  // this test is obviously prone to sabotage.
  return testThatNpmInstallThrows("non-existant-package-gggg", "100.0.0",
    /no npm package named 'non-existant-package-gggg' in the npm registry/);
});

selftest.define("npm - install - messages - npm version doesn't exist", ["net"], () => {
  // the 'cost-of-modules' npm really exists but hopefully never this minor ver.
  return testThatNpmInstallThrows("cost-of-modules", "0.999.2",
    /cost-of-modules version 0.999.2 is not available in the npm registry/);
});

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const BANNED_TOOL_PACKAGES = Object.freeze([
  'sqlite3',
  'kexec',
  'pathwatcher',
  'vscode-nsfw',
]);

const ALLOWED_TOOL_ADDON_PATTERN = /^@parcel\/watcher[^/]*\/watcher\.node$/;

/**
 * Parse expected `dev_bundle` component versions from `meteor` and
 * `scripts/build-dev-bundle-common.sh`.
 *
 * @param {string} repoRoot Root directory of the Meteor checkout.
 * @returns {{ bundleVersion: string, nodeVersion: string, mongoVersion: string, npmVersion: string }}
 */
function parseDevBundleVersions(repoRoot) {
  const meteorPath = path.join(repoRoot, 'meteor');
  const commonPath = path.join(repoRoot, 'scripts', 'build-dev-bundle-common.sh');

  const meteorScript = fs.readFileSync(meteorPath, 'utf8');
  const commonScript = fs.readFileSync(commonPath, 'utf8');

  const bundleMatch = meteorScript.match(/^BUNDLE_VERSION=(\S+)/m);
  const nodeMatch = commonScript.match(/^NODE_VERSION=(\S+)/m);
  const mongoMatch = commonScript.match(/^MONGO_VERSION_64BIT=(\S+)/m);
  const npmMatch = commonScript.match(/^NPM_VERSION=(\S+)/m);

  if (!bundleMatch || !nodeMatch || !mongoMatch || !npmMatch) {
    throw new Error(
      `Could not parse expected dev_bundle versions from ${meteorPath} and ${commonPath}`
    );
  }

  return {
    bundleVersion: bundleMatch[1],
    nodeVersion: nodeMatch[1],
    mongoVersion: mongoMatch[1],
    npmVersion: npmMatch[1],
  };
}

/**
 * Recursively list `.node` native addon binaries beneath `rootDir` as sorted
 * POSIX relative paths. Returns an empty array if `rootDir` does not exist.
 *
 * @param {string} rootDir Directory to scan.
 * @returns {string[]}
 */
function findNativeAddons(rootDir) {
  if (!fs.existsSync(rootDir)) {
    return [];
  }

  const results = [];

  function walk(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.node')) {
        const rel = path.relative(rootDir, fullPath).split(path.sep).join('/');
        results.push(rel);
      }
    }
  }

  walk(rootDir);
  results.sort();
  return results;
}

/**
 * Enforce the Phase 5 zero-compile native addon invariants inside a built
 * `dev_bundle` directory.
 *
 * @param {string} devBundleDir Path to the unpacked `dev_bundle` directory.
 * @returns {{ toolAddons: string[] }}
 */
function validateNativeAddons(devBundleDir) {
  const serverNodeModules = path.join(devBundleDir, 'server-lib', 'node_modules');
  const toolNodeModules = path.join(devBundleDir, 'lib', 'node_modules');

  const serverAddons = findNativeAddons(serverNodeModules);
  if (serverAddons.length > 0) {
    throw new Error(
      `Unexpected native addons in server-lib/node_modules: ${serverAddons.join(', ')}`
    );
  }

  const toolAddons = findNativeAddons(toolNodeModules);
  const unexpectedAddons = toolAddons.filter(
    (relPath) => !ALLOWED_TOOL_ADDON_PATTERN.test(relPath)
  );
  if (unexpectedAddons.length > 0) {
    throw new Error(
      `Unexpected native addons in lib/node_modules: ${unexpectedAddons.join(', ')}`
    );
  }

  const presentBanned = BANNED_TOOL_PACKAGES.filter((pkgName) =>
    fs.existsSync(path.join(toolNodeModules, pkgName))
  );
  if (presentBanned.length > 0) {
    throw new Error(
      `Removed native tool packages still present in lib/node_modules: ${presentBanned.join(', ')}`
    );
  }

  return { toolAddons };
}

function runCommand(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    timeout: 30_000,
    ...options,
  });
}

/**
 * Run the full offline smoke verification suite against an unpacked `dev_bundle`.
 *
 * @param {{ repoRoot: string, devBundleDir: string, runMeteorBoot?: boolean }} params
 * @returns {{ bundleVersion: string, nodeVersion: string, npmVersion: string, mongoVersion: string, toolAddons: string[] }}
 */
function verifyDevBundle({ repoRoot, devBundleDir, runMeteorBoot = true }) {
  const versions = parseDevBundleVersions(repoRoot);

  const versionFile = path.join(devBundleDir, '.bundle_version.txt');
  const actualBundleVersion = fs.readFileSync(versionFile, 'utf8').trim();
  if (actualBundleVersion !== versions.bundleVersion) {
    throw new Error(
      `Expected .bundle_version.txt="${versions.bundleVersion}", got "${actualBundleVersion}"`
    );
  }

  const bundleBinDir = path.join(devBundleDir, 'bin');
  const nodeBin = path.join(bundleBinDir, 'node');
  const npmBin = path.join(bundleBinDir, 'npm');
  const mongodBin = path.join(devBundleDir, 'mongodb', 'bin', 'mongod');
  const mongosBin = path.join(devBundleDir, 'mongodb', 'bin', 'mongos');

  const pathEnv = `${bundleBinDir}${path.delimiter}${process.env.PATH || ''}`;

  const actualNodeVersion = runCommand(nodeBin, ['-v']).trim();
  if (actualNodeVersion !== `v${versions.nodeVersion}`) {
    throw new Error(
      `Expected dev_bundle node "v${versions.nodeVersion}", got "${actualNodeVersion}"`
    );
  }

  const actualNpmVersion = runCommand(npmBin, ['-v'], {
    env: { ...process.env, PATH: pathEnv },
  }).trim();
  if (actualNpmVersion !== versions.npmVersion) {
    throw new Error(
      `Expected dev_bundle npm "${versions.npmVersion}", got "${actualNpmVersion}"`
    );
  }

  const mongodOutput = runCommand(mongodBin, ['--version']);
  if (!mongodOutput.includes(`db version v${versions.mongoVersion}`)) {
    throw new Error(
      `Expected mongod version "db version v${versions.mongoVersion}", got:\n${mongodOutput}`
    );
  }

  fs.accessSync(mongosBin, fs.constants.X_OK);

  const { toolAddons } = validateNativeAddons(devBundleDir);

  const toolNodeModules = path.join(devBundleDir, 'lib', 'node_modules');
  const devBundleHelper = path.join(repoRoot, 'tools', 'cli', 'dev-bundle.js');
  const springboardHelper = path.join(
    repoRoot,
    'tools',
    'cli',
    'springboard-spawn.js'
  );

  const runtimeProbe = [
    "const assert = require('assert');",
    "const { DatabaseSync } = require('node:sqlite');",
    "const db = new DatabaseSync(':memory:');",
    "assert.strictEqual(db.prepare('SELECT 1 AS ok').get().ok, 1);",
    'db.close();',
    "const watcher = require('@parcel/watcher');",
    "assert.strictEqual(typeof watcher.subscribe, 'function');",
    `require(${JSON.stringify(devBundleHelper)});`,
    `const sp = require(${JSON.stringify(springboardHelper)});`,
    "assert.strictEqual(typeof sp.spawnSpringboardProcess, 'function');",
  ].join(' ');

  runCommand(nodeBin, ['-e', runtimeProbe], {
    env: { ...process.env, PATH: pathEnv, NODE_PATH: toolNodeModules },
  });

  if (runMeteorBoot) {
    const meteorBin = path.join(repoRoot, 'meteor');
    const offlineEnv = {
      ...process.env,
      METEOR_DISABLE_ATMOSPHERE: '1',
    };

    const archOutput = runCommand(meteorBin, ['--arch'], {
      cwd: repoRoot,
      env: offlineEnv,
      timeout: 60_000,
    });
    if (!/^os\./m.test(archOutput)) {
      throw new Error(
        `Expected ./meteor --arch output to contain "os.<arch>", got:\n${archOutput}`
      );
    }

    runCommand(meteorBin, ['--help'], {
      cwd: repoRoot,
      env: offlineEnv,
      timeout: 60_000,
    });
  }

  return {
    ...versions,
    toolAddons,
  };
}

function parseArgs(argv, repoRoot) {
  let devBundleDir = path.join(repoRoot, 'dev_bundle');
  let runMeteorBoot = true;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dev-bundle' && i + 1 < argv.length) {
      devBundleDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--skip-meteor-boot') {
      runMeteorBoot = false;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { devBundleDir, runMeteorBoot };
}

if (require.main === module) {
  const repoRoot = path.resolve(__dirname, '..', '..');
  try {
    const { devBundleDir, runMeteorBoot } = parseArgs(
      process.argv.slice(2),
      repoRoot
    );
    const summary = verifyDevBundle({
      repoRoot,
      devBundleDir,
      runMeteorBoot,
    });
    console.log(
      `dev_bundle smoke passed: bundle=${summary.bundleVersion}, node=v${summary.nodeVersion}, npm=${summary.npmVersion}, mongo=${summary.mongoVersion}, toolAddons=${summary.toolAddons.join(', ') || 'none'}`
    );
  } catch (error) {
    console.error(`dev_bundle smoke failed: ${error.message}`);
    process.exit(1);
  }
}

module.exports = {
  ALLOWED_TOOL_ADDON_PATTERN,
  BANNED_TOOL_PACKAGES,
  findNativeAddons,
  parseDevBundleVersions,
  validateNativeAddons,
  verifyDevBundle,
};

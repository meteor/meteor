'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HARNESS_PACKAGES = new Set([
  'tinytest',
  'test-helpers',
  'test-in-console',
  'test-in-browser',
  'driver-test',
]);

const PACKAGE_JS_TIMEOUT_MS = 5000;
const ISOPACKETS_FILE = 'tools/tool-env/isopackets.js';
const SELF_TEST_APP_DIRS = ['tools/tests/apps', 'tools/static-assets'];

/**
 * @typedef {{
 *   name: string,
 *   dir: string,
 *   hasTests: boolean,
 *   uses: Set<string>,
 *   weakUses: Set<string>,
 *   testUses: Set<string>,
 *   pluginUses: Set<string>,
 *   registersPlugin: boolean,
 *   loadError: string|null,
 * }} PackageInfo
 */

/**
 * @typedef {{
 *   packages: Map<string, PackageInfo>,
 *   packageForFile(path: string): string|null,
 *   affectedTestPackages(changed: Iterable<string>): string[],
 *   weakDependents(changed: Iterable<string>): string[],
 *   runtimeClosure(names: Iterable<string>): Set<string>,
 *   isopacketRoots: string[],
 *   selfTestAppRoots: string[],
 * }} PackageGraph
 */

function findPackageDirs(repoRoot, dir, found = []) {
  for (const entry of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') {
      continue;
    }
    const child = `${dir}/${entry.name}`;
    if (fs.existsSync(path.join(repoRoot, child, 'package.js'))) {
      found.push(child);
    } else {
      findPackageDirs(repoRoot, child, found);
    }
  }
  return found;
}

function packageNames(arg) {
  return [].concat(arg)
    .filter((name) => typeof name === 'string')
    .map((name) => name.split('@')[0].trim())
    .filter(Boolean);
}

function noopProxy() {
  return new Proxy({}, { get: () => () => {} });
}

function makeApi(sink, weakSink) {
  return new Proxy({}, {
    get(_, prop) {
      if (prop === 'use') {
        return (names, archOrOptions, maybeOptions) => {
          const options = archOrOptions && typeof archOrOptions === 'object' && !Array.isArray(archOrOptions)
            ? archOrOptions
            : maybeOptions || {};
          const target = options.weak ? weakSink : sink;
          if (target) packageNames(names).forEach((name) => target.add(name));
        };
      }
      if (prop === 'imply') {
        return (names) => packageNames(names).forEach((name) => sink.add(name));
      }
      return () => {};
    },
  });
}

function loadPackage(repoRoot, dir) {
  const file = path.join(repoRoot, dir, 'package.js');
  const info = {
    name: path.basename(dir),
    dir,
    hasTests: false,
    uses: new Set(),
    weakUses: new Set(),
    testUses: new Set(),
    pluginUses: new Set(),
    registersPlugin: false,
    loadError: null,
  };

  const registerBuildPlugin = (options) => {
    info.registersPlugin = true;
    packageNames((options && options.use) || []).forEach((name) => info.pluginUses.add(name));
  };
  const Package = new Proxy({
    describe(options) {
      if (options && options.name) info.name = options.name;
    },
    onUse(callback) {
      callback(makeApi(info.uses, info.weakUses));
    },
    onTest(callback) {
      info.hasTests = true;
      callback(makeApi(info.testUses));
    },
    registerBuildPlugin,
    _transitional_registerBuildPlugin: registerBuildPlugin,
  }, {
    get: (target, prop) => (prop in target ? target[prop] : () => {}),
  });
  Package.on_use = Package.onUse;
  Package.on_test = Package.onTest;

  const sandbox = {
    Package,
    Npm: new Proxy({
      require(id) {
        if (id !== 'path') throw new Error(`Npm.require('${id}') is not available while loading package.js`);
        return path;
      },
    }, {
      get: (target, prop) => (prop in target ? target[prop] : () => {}),
    }),
    Cordova: noopProxy(),
    global: {},
    process: { env: {} },
    console: { log() {}, warn() {}, error() {} },
    __dirname: path.join(repoRoot, dir),
    __filename: file,
  };

  try {
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox, {
      filename: file,
      timeout: PACKAGE_JS_TIMEOUT_MS,
    });
  } catch (error) {
    info.loadError = error && error.message ? error.message : String(error);
  }
  return info;
}

// isopackets.js mixes import and require, so read the literal instead of loading it.
function readIsopacketRoots(repoRoot) {
  const file = path.join(repoRoot, ISOPACKETS_FILE);
  if (!fs.existsSync(file)) return [];
  const block = /export const ISOPACKETS = \{([\s\S]*?)\n\};/.exec(fs.readFileSync(file, 'utf8'));
  const names = block
    ? [...block[1].replace(/\/\/.*$/gm, '').matchAll(/['"]([^'"]+)['"]/g)].map((match) => match[1])
    : [];
  if (names.length === 0) throw new Error(`no ISOPACKETS list in ${ISOPACKETS_FILE}`);
  return names;
}

function readSelfTestAppRoots(repoRoot) {
  const names = new Set();
  for (const dir of SELF_TEST_APP_DIRS) {
    if (!fs.existsSync(path.join(repoRoot, dir))) continue;
    for (const app of fs.readdirSync(path.join(repoRoot, dir))) {
      const file = path.join(repoRoot, dir, app, '.meteor', 'packages');
      if (!fs.existsSync(file)) continue;
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        const name = line.replace(/#.*/, '').trim().split('@')[0];
        if (name) names.add(name);
      }
    }
  }
  return [...names].sort();
}

/** @returns {PackageGraph} */
function loadPackageGraph(repoRoot) {
  const packagesRoot = path.join(repoRoot, 'packages');
  if (!fs.existsSync(packagesRoot)) {
    throw new Error(`no packages directory under ${repoRoot}`);
  }

  const packages = new Map();
  const dirToName = new Map();
  for (const dir of findPackageDirs(repoRoot, 'packages')) {
    const info = loadPackage(repoRoot, dir);
    if (packages.has(info.name)) {
      throw new Error(`duplicate package name ${info.name} in ${packages.get(info.name).dir} and ${dir}`);
    }
    if (info.name !== 'meteor') info.uses.add('meteor');
    packages.set(info.name, info);
    dirToName.set(dir, info.name);
  }
  if (packages.size === 0) {
    throw new Error('no packages found');
  }

  const runtimeEdges = (name) => {
    const info = packages.get(name);
    return info ? [...info.uses, ...info.pluginUses] : [];
  };

  function closure(seeds, stopAt) {
    const seen = new Set();
    const stack = [...seeds];
    while (stack.length > 0) {
      const name = stack.pop();
      if (seen.has(name)) continue;
      seen.add(name);
      if (!stopAt.has(name)) stack.push(...runtimeEdges(name));
    }
    return seen;
  }

  const testClosures = new Map();
  function testClosureStoppingAtHarness(info) {
    if (!testClosures.has(info.name)) {
      testClosures.set(
        info.name,
        closure([...info.uses, ...info.pluginUses, ...info.testUses], HARNESS_PACKAGES),
      );
    }
    return testClosures.get(info.name);
  }

  return {
    packages,

    packageForFile(file) {
      const segments = file.replace(/^\.\//, '').split('/');
      for (let length = segments.length - 1; length > 0; length--) {
        const name = dirToName.get(segments.slice(0, length).join('/'));
        if (name) return name;
      }
      return null;
    },

    affectedTestPackages(changed) {
      const changedSet = new Set(changed);
      const affected = [];
      for (const info of packages.values()) {
        if (!info.hasTests) continue;
        if (changedSet.has(info.name) || [...testClosureStoppingAtHarness(info)].some((name) => changedSet.has(name))) {
          affected.push(info.name);
        }
      }
      return affected.sort();
    },

    weakDependents(changed) {
      const changedSet = new Set(changed);
      return [...packages.values()]
        .filter((info) => info.hasTests && [...info.weakUses].some((name) => changedSet.has(name)))
        .map((info) => info.name)
        .sort();
    },

    runtimeClosure(names) {
      return closure(names, new Set());
    },

    isopacketRoots: readIsopacketRoots(repoRoot),
    selfTestAppRoots: readSelfTestAppRoots(repoRoot),
  };
}

module.exports = { loadPackageGraph, HARNESS_PACKAGES };

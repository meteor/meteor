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
const SELF_TEST_DIR = 'tools/tests';
const SKELETON_PREFIX = 'skel-';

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
 *   selfTestFiles: SelfTestFile[],
 * }} PackageGraph
 */

/**
 * @typedef {{
 *   file: string,
 *   fixtures: string[],
 *   packages: Set<string>,
 *   unbounded: string|null,
 * }} SelfTestFile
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

function assertPackageSubmodulesPresent(repoRoot) {
  const file = path.join(repoRoot, '.gitmodules');
  if (!fs.existsSync(file)) return;
  for (const match of fs.readFileSync(file, 'utf8').matchAll(/^\s*path\s*=\s*(\S+)/gm)) {
    const dir = match[1];
    if (!dir.startsWith('packages/')) continue;
    const full = path.join(repoRoot, dir);
    if (!fs.existsSync(full) || fs.readdirSync(full).length === 0) {
      throw new Error(`submodule ${dir} is empty, so its packages are missing from the graph; run: git submodule update --init ${dir}`);
    }
  }
}

function readMeteorPackages(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n')
    .map((line) => line.replace(/#.*/, '').trim().split('@')[0])
    .filter(Boolean);
}

function listDirs(repoRoot, dir) {
  const full = path.join(repoRoot, dir);
  if (!fs.existsSync(full)) return [];
  return fs.readdirSync(full, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

function readSelfTestAppRoots(repoRoot) {
  const names = new Set();
  for (const dir of SELF_TEST_APP_DIRS) {
    for (const app of listDirs(repoRoot, dir)) {
      readMeteorPackages(path.join(repoRoot, dir, app, '.meteor', 'packages')).forEach((name) => names.add(name));
    }
  }
  return [...names].sort();
}

const STRING_LITERAL = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
const SINGLE_STRING_LITERAL = new RegExp(`^(?:${STRING_LITERAL.source})$`);

function stringLiterals(source) {
  return [...source.matchAll(STRING_LITERAL)].map((match) => match[0].slice(1, -1));
}

// Source text of each argument of the call whose '(' precedes `start`.
function callArguments(source, start) {
  const args = [];
  let depth = 0;
  let current = '';
  for (let i = start; i < source.length; i++) {
    const quoted = /^["'`]/.test(source[i]) ? new RegExp(STRING_LITERAL.source, 'y') : null;
    if (quoted) {
      quoted.lastIndex = i;
      const match = quoted.exec(source);
      if (match) {
        current += match[0];
        i += match[0].length - 1;
        continue;
      }
    }
    const char = source[i];
    if ('([{'.includes(char)) depth++;
    if (')]}'.includes(char)) {
      if (depth === 0) break;
      depth--;
    }
    if (char === ',' && depth === 0) {
      args.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  if (current.trim()) args.push(current.trim());
  return args;
}

function callsTo(source, pattern) {
  return [...source.matchAll(pattern)].map((match) => callArguments(source, match.index + match[0].length));
}

function readSelfTestFiles(repoRoot, packages, runtimeClosure, isopacketRoots) {
  const testsDir = path.join(repoRoot, SELF_TEST_DIR);
  if (!fs.existsSync(testsDir)) return [];
  const apps = listDirs(repoRoot, `${SELF_TEST_DIR}/apps`);
  const fixturePackages = listDirs(repoRoot, `${SELF_TEST_DIR}/packages`);
  const dataDirs = listDirs(repoRoot, SELF_TEST_DIR).filter((name) => name !== 'apps' && name !== 'packages');
  const scriptDirs = new Set(dataDirs.filter((name) => fs.readdirSync(path.join(testsDir, name)).some((entry) => entry.endsWith('.js'))));
  const fixtureNames = new Set([...apps, ...fixturePackages, ...dataDirs]);
  const skeletonRoots = listDirs(repoRoot, 'tools/static-assets')
    .filter((name) => name.startsWith(SKELETON_PREFIX))
    .flatMap((name) => readMeteorPackages(path.join(repoRoot, 'tools/static-assets', name, '.meteor', 'packages')));

  const fixtureRoots = (name) => {
    const roots = [];
    if (apps.includes(name)) {
      const appDir = `${SELF_TEST_DIR}/apps/${name}`;
      roots.push(...readMeteorPackages(path.join(repoRoot, appDir, '.meteor', 'packages')));
      for (const dir of findPackageDirsIn(repoRoot, `${appDir}/packages`)) roots.push(...fixturePackageUses(repoRoot, dir));
    }
    if (fixturePackages.includes(name)) roots.push(...fixturePackageUses(repoRoot, `${SELF_TEST_DIR}/packages/${name}`));
    return roots;
  };

  const result = [];
  for (const entry of fs.readdirSync(testsDir).filter((name) => name.endsWith('.js')).sort()) {
    const source = fs.readFileSync(path.join(testsDir, entry), 'utf8');
    if (!/\bdefine\(/.test(source)) continue;

    const literals = stringLiterals(source);
    const fixtures = [...new Set(literals.filter((literal) => fixtureNames.has(literal)))].sort();
    const roots = [...isopacketRoots];
    for (const literal of literals) {
      const text = literal.replace(/\\[nrt]/g, ' ');
      for (const word of text.split(/[^A-Za-z0-9:._-]+/)) {
        for (const name of [word, word.replace(/\.+$/, '')]) {
          if (packages.has(name)) roots.push(name);
        }
      }
    }
    for (const fixture of fixtures) roots.push(...fixtureRoots(fixture));
    if (literals.includes('create')) roots.push(...skeletonRoots);
    if (literals.includes('test-packages')) roots.push(...HARNESS_PACKAGES);

    const file = entry.replace(/\.js$/, '');
    const unbounded = unboundedReason(source, literals, scriptDirs);
    result.push({
      file,
      fixtures,
      packages: runtimeClosure(roots),
      unbounded,
    });
  }
  return result;
}

function unboundedReason(source, literals, scriptDirs) {
  if (/\bwarehouse\b/.test(source)) return 'builds a test warehouse';
  const isLiteral = (arg) => arg !== undefined && SINGLE_STRING_LITERAL.test(arg) && !(arg.startsWith('`') && arg.includes('${'));
  const templates = [
    ...callsTo(source, /\.createApp\(/g).map((args) => args[1]),
    ...callsTo(source, /\.createPackage\(/g).map((args) => args[2]),
  ];
  if (templates.some((arg) => !isLiteral(arg))) return 'picks a fixture at run time';
  const dir = literals.find((literal) => scriptDirs.has(literal));
  return dir ? `runs the scripts in tools/tests/${dir}` : null;
}

function findPackageDirsIn(repoRoot, dir) {
  return listDirs(repoRoot, dir).map((name) => `${dir}/${name}`).filter((child) => fs.existsSync(path.join(repoRoot, child, 'package.js')));
}

function fixturePackageUses(repoRoot, dir) {
  if (!fs.existsSync(path.join(repoRoot, dir, 'package.js'))) return [];
  const info = loadPackage(repoRoot, dir);
  return [...info.uses, ...info.pluginUses];
}

/** @returns {PackageGraph} */
function loadPackageGraph(repoRoot) {
  const packagesRoot = path.join(repoRoot, 'packages');
  if (!fs.existsSync(packagesRoot)) {
    throw new Error(`no packages directory under ${repoRoot}`);
  }

  assertPackageSubmodulesPresent(repoRoot);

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

  const runtimeClosure = (names) => closure(names, new Set());
  const isopacketRoots = readIsopacketRoots(repoRoot);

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

    runtimeClosure,

    isopacketRoots,
    selfTestAppRoots: readSelfTestAppRoots(repoRoot),
    selfTestFiles: readSelfTestFiles(repoRoot, packages, runtimeClosure, isopacketRoots),
  };
}

module.exports = { loadPackageGraph, HARNESS_PACKAGES };

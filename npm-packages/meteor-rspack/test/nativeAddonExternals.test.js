const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

const {
  createNativeAddonExternals,
  getPackageName,
  isNativeAddonPackage,
  shouldForceBundle,
  toBareSpecifier,
} = require('../lib/nativeAddonExternals.js');

function addPackage(base, name, packageJson = {}, files = []) {
  const packageDir = path.join(base, 'node_modules', ...name.split('/'));
  fs.mkdirSync(packageDir, { recursive: true });
  fs.writeFileSync(
    path.join(packageDir, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', ...packageJson })
  );
  for (const file of files) {
    const filePath = path.join(packageDir, file);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, 'fixture');
  }
  return packageDir;
}

function invoke(external, context, request) {
  return new Promise((resolve, reject) => {
    external({ context, request }, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    });
  });
}

test('parses scoped and unscoped package requests', () => {
  assert.equal(getPackageName('plain/subpath'), 'plain');
  assert.equal(getPackageName('@scope/pkg/subpath'), '@scope/pkg');
  assert.equal(getPackageName('@scope'), null);
});

test('detects installed native evidence without header-only false positives', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rspack-native-detect-'));
  try {
    const nativeBinary = addPackage(root, 'native-binary', {}, [
      'prebuilds/linux-x64/addon.node',
    ]);
    const bindingGyp = addPackage(root, 'binding-gyp', {}, ['binding.gyp']);
    const runtimeLoader = addPackage(root, 'runtime-loader', {
      optionalDependencies: { 'node-gyp-build': '^4.0.0' },
    });
    const headerOnly = addPackage(root, 'header-only', {
      dependencies: { 'node-addon-api': '^8.0.0', nan: '^2.0.0' },
    });
    const emptyPrebuilds = addPackage(root, 'empty-prebuilds');
    fs.mkdirSync(path.join(emptyPrebuilds, 'prebuilds'));

    assert.equal(isNativeAddonPackage(nativeBinary), true);
    assert.equal(isNativeAddonPackage(bindingGyp), true);
    assert.equal(isNativeAddonPackage(runtimeLoader), true);
    assert.equal(isNativeAddonPackage(headerOnly), false);
    assert.equal(isNativeAddonPackage(emptyPrebuilds), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('externalizes package roots, subpaths, and direct node binaries', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rspack-native-external-'));
  try {
    const appDir = path.join(root, 'app');
    const issuer = path.join(appDir, 'src', 'feature');
    fs.mkdirSync(issuer, { recursive: true });
    addPackage(appDir, '@scope/native', {}, [
      'build/Release/addon.node',
    ]);

    const external = createNativeAddonExternals();
    assert.equal(
      await invoke(external, issuer, '@scope/native'),
      'commonjs @scope/native'
    );
    assert.equal(
      await invoke(external, issuer, '@scope/native/subpath'),
      'commonjs @scope/native/subpath'
    );
    assert.equal(
      await invoke(
        external,
        path.join(appDir, 'node_modules', '@scope', 'native'),
        './build/Release/addon.node'
      ),
      'commonjs @scope/native/build/Release/addon.node'
    );
    assert.equal(
      await invoke(external, issuer, path.join(root, 'outside.node')),
      undefined
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loads the nested native dependency after relocating the bundle', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rspack-native-nested-'));
  try {
    const appDir = path.join(root, 'app');
    const bundleDir = path.join(appDir, '_build', 'server');
    fs.mkdirSync(bundleDir, { recursive: true });
    const nestedDir = addPackage(appDir, 'parent', { exports: './index.js' });
    const top = addPackage(appDir, 'duplicate');
    fs.writeFileSync(path.join(top, 'index.js'), 'module.exports = 1');
    const nested = addPackage(nestedDir, 'duplicate', { exports: './lib/entry.js' }, [
      'binding.gyp', 'lib/entry.js', 'lib/addon.node',
    ]);
    fs.writeFileSync(path.join(nested, 'lib/entry.js'), 'module.exports = 2');

    const external = createNativeAddonExternals({ bundleDir });
    const selected = await invoke(external, nestedDir, 'duplicate');
    const binary = await invoke(external, path.join(nested, 'lib'), './addon.node');
    assert.ok(selected.startsWith('commonjs '));
    assert.ok(binary.startsWith('commonjs '));
    assert.equal(
      await invoke(external, path.join(appDir, 'other'), 'duplicate'),
      undefined
    );
    const deployed = path.join(root, 'deployed');
    fs.renameSync(appDir, deployed);
    const load = createRequire(path.join(deployed, '_build/server/server-rspack.cjs'));
    assert.equal(load('duplicate'), 1);
    assert.equal(load(selected.slice('commonjs '.length)), 2);
    assert.equal(load.resolve(binary.slice('commonjs '.length)),
      path.join(deployed, 'node_modules/parent/node_modules/duplicate/lib/addon.node'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lets users force detected packages and direct binaries through Rspack', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rspack-native-force-'));
  try {
    const appDir = path.join(root, 'app');
    const issuer = path.join(appDir, 'src');
    const packageDir = addPackage(appDir, '@scope/false-positive', {}, [
      'binding.gyp',
      'build/Release/addon.node',
    ]);

    const external = createNativeAddonExternals({
      forceBundle: ['@scope/false-positive'],
    });
    assert.equal(
      await invoke(external, issuer, '@scope/false-positive'),
      undefined
    );
    assert.equal(
      await invoke(external, issuer, '@scope/false-positive/pure-js'),
      undefined
    );
    assert.equal(
      await invoke(
        external,
        packageDir,
        './build/Release/addon.node'
      ),
      undefined
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('uses the installed workspace link when an issuer lives outside the application', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rspack-linked-native-'));
  try {
    const app = path.join(root, 'app');
    const bundleDir = path.join(app, '_build');
    const workspace = path.join(root, 'packages', 'wrapper');
    fs.mkdirSync(path.join(app, 'node_modules'), { recursive: true });
    const nested = addPackage(workspace, 'native-addon', { gypfile: true }, ['index.js']);
    fs.writeFileSync(path.join(nested, 'index.js'), 'module.exports = 2;');
    fs.writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({ name: 'wrapper' }));
    const installed = path.join(app, 'node_modules', 'wrapper');
    fs.symlinkSync(workspace, installed, 'junction');
    const external = createNativeAddonExternals({ bundleDir });
    const result = await invoke(external, workspace, 'native-addon');

    // A deployed installation contains the package, without the source workspace.
    fs.unlinkSync(installed);
    fs.renameSync(workspace, installed);
    assert.equal(createRequire(path.join(bundleDir, 'server.cjs'))(result.slice('commonjs '.length)), 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('supports path, regular expression, and function forceBundle conditions', () => {
  const details = {
    request: 'native-package/subpath',
    packageName: 'native-package',
    packageDir: path.join('/app', 'node_modules', 'native-package'),
    resourcePath: path.join(
      '/app',
      'node_modules',
      'native-package',
      'subpath.js'
    ),
  };

  assert.equal(shouldForceBundle(['native-package'], details), true);
  assert.equal(
    shouldForceBundle([/node_modules[\\/]native-package/], details),
    true
  );
  assert.equal(
    shouldForceBundle([(resource) => resource.endsWith('subpath.js')], details),
    true
  );
  assert.equal(shouldForceBundle(['different-package'], details), false);
});

test('matches logical overrides against the resolved entry of a bare package request', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rspack-native-entry-'));
  try {
    addPackage(root, 'native-wrapper', { main: 'lib/index.js', gypfile: true }, ['lib/index.js']);
    const conditions = { and: [/node_modules/, { or: [[/lib[\\/]index\.js$/], /unused/] }] };
    const external = createNativeAddonExternals({ forceBundle: [conditions] });
    assert.equal(await invoke(external, root, 'native-wrapper'), undefined);
    const excluded = createNativeAddonExternals({
      forceBundle: [{ and: [conditions, { not: /lib[\\/]index\.js$/ }] }],
    });
    assert.equal(await invoke(excluded, root, 'native-wrapper'), 'commonjs native-wrapper');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('can disable automatic native addon externalization', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rspack-native-disable-'));
  try {
    const appDir = path.join(root, 'app');
    addPackage(appDir, 'native-package', {}, ['binding.gyp']);

    const external = createNativeAddonExternals({ enabled: false });
    assert.equal(
      await invoke(external, path.join(appDir, 'src'), 'native-package'),
      undefined
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('converts POSIX and Windows node_modules paths to bare specifiers', () => {
  assert.equal(
    toBareSpecifier('/app/node_modules/@scope/pkg/addon.node'),
    '@scope/pkg/addon.node'
  );
  assert.equal(
    toBareSpecifier('C:\\app\\node_modules\\pkg\\addon.node'),
    'pkg/addon.node'
  );
  assert.equal(toBareSpecifier('/app/addon.node'), null);
});

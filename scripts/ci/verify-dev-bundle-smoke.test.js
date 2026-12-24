'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  parseDevBundleVersions,
  validateNativeAddons,
} = require('./verify-dev-bundle-smoke');

function makeTempBundle(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-bundle-smoke-test-'));
  for (const relPath of files) {
    const fullPath = path.join(root, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, '');
  }
  return root;
}

describe('verify-dev-bundle-smoke', () => {
  it('parses bundle, node, mongo, and npm versions from repository files', () => {
    const repoRoot = path.resolve(__dirname, '..', '..');
    const versions = parseDevBundleVersions(repoRoot);

    expect(versions.bundleVersion).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    expect(versions.nodeVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(versions.mongoVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(versions.npmVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('accepts a dev_bundle containing only prebuilt @parcel/watcher binaries', () => {
    const bundleDir = makeTempBundle([
      'lib/node_modules/@parcel/watcher-linux-x64-glibc/watcher.node',
      'lib/node_modules/underscore/underscore.js',
      'server-lib/node_modules/promise/index.js',
    ]);

    try {
      const result = validateNativeAddons(bundleDir);
      expect(result.toolAddons).toEqual([
        '@parcel/watcher-linux-x64-glibc/watcher.node',
      ]);
    } finally {
      fs.rmSync(bundleDir, { recursive: true, force: true });
    }
  });

  it('rejects unexpected native addons in lib/node_modules', () => {
    const bundleDir = makeTempBundle([
      'lib/node_modules/@parcel/watcher-linux-x64-glibc/watcher.node',
      'lib/node_modules/better-sqlite3/build/Release/better_sqlite3.node',
    ]);

    try {
      expect(() => validateNativeAddons(bundleDir)).toThrow(
        /Unexpected native addons in lib\/node_modules:.*better_sqlite3\.node/
      );
    } finally {
      fs.rmSync(bundleDir, { recursive: true, force: true });
    }
  });

  it('rejects native addons in server-lib/node_modules', () => {
    const bundleDir = makeTempBundle([
      'server-lib/node_modules/fibers/bin/linux-x64/fibers.node',
    ]);

    try {
      expect(() => validateNativeAddons(bundleDir)).toThrow(
        /Unexpected native addons in server-lib\/node_modules:.*fibers\.node/
      );
    } finally {
      fs.rmSync(bundleDir, { recursive: true, force: true });
    }
  });

  it('rejects removed native tool packages even without compiled binaries', () => {
    const bundleDir = makeTempBundle([
      'lib/node_modules/kexec/package.json',
      'lib/node_modules/sqlite3/package.json',
    ]);

    try {
      expect(() => validateNativeAddons(bundleDir)).toThrow(
        /Removed native tool packages still present in lib\/node_modules: sqlite3, kexec/
      );
    } finally {
      fs.rmSync(bundleDir, { recursive: true, force: true });
    }
  });
});

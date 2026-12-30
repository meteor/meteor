import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [workspace, presetOption] = process.argv.slice(2);
if (!workspace || (presetOption && presetOption !== '--registry-preset') || process.argv.length > 4) {
  throw new Error('Usage: check-checkout.mjs <prepared-directory> [--registry-preset]');
}
const checkout = resolve(workspace, 'meteor');
const meteor = join(checkout, 'meteor');
const cli = join(checkout, 'dev_bundle', 'lib');
const atmosphere = join(checkout, 'packages', 'babel-compiler', '.npm', 'package');
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const scratch = mkdtempSync(join(tmpdir(), 'meteor-babel-app-'));
try {
  const app = join(scratch, 'app');
  cpSync(fileURLToPath(new URL('./checkout-app', import.meta.url)), app, { recursive: true });
  const coverage = join(scratch, 'coverage');
  execFileSync(meteor, ['npm', 'ci'], { cwd: app, stdio: 'inherit' });
  execFileSync(meteor, ['build', join(scratch, 'output'), '--directory'], {
    cwd: app,
    stdio: 'inherit',
    env: { ...process.env, NODE_V8_COVERAGE: coverage },
  });

  // SWC can build this fixture successfully without exercising Atmosphere's Babel.
  const executed = new Set();
  for (const filename of readdirSync(coverage).filter(name => /^coverage-.*\.json$/.test(name))) {
    for (const { url, functions } of readJson(join(coverage, filename)).result) {
      if (url.endsWith('/babel-preset-meteor/index.js') &&
          functions.slice(1).some(fn => fn.ranges[0].count > 0)) {
        executed.add(url);
      }
      if (url.endsWith('/@meteorjs/babel/index.js') &&
          functions.some(fn => fn.functionName === 'exports.compile' && fn.ranges[0].count > 0)) {
        executed.add(url);
      }
    }
  }
  const name = '@meteorjs/babel';
  const tarball = join(workspace, basename(readJson(join(cli, 'package.json')).dependencies[name]));
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(tarball)).digest('base64');
  const cliLock = readJson(join(cli, 'package-lock.json'));
  const atmosphereLock = readJson(join(atmosphere, 'npm-shrinkwrap.json'));
  assert.equal(cliLock.packages['node_modules/' + name].integrity, integrity, 'CLI compiler archive');
  assert.equal(atmosphereLock.dependencies[name].integrity, integrity, 'Atmosphere compiler archive');
  for (const consumer of [cli, atmosphere]) {
    const file = realpathSync(join(consumer, 'node_modules', name, 'index.js'));
    assert.ok(executed.has(pathToFileURL(file).href), 'Expected the build to compile with ' + file);
    const compilerManifest = readJson(join(consumer, 'node_modules', name, 'package.json'));
    const presetSpec = compilerManifest.dependencies['babel-preset-meteor'];
    const presetPath = createRequire(file).resolve('babel-preset-meteor');
    if (consumer === atmosphere) {
      assert.ok(executed.has(pathToFileURL(realpathSync(presetPath)).href), 'Expected the legacy build to use ' + presetPath);
    }
    if (presetOption === '--registry-preset') {
      const source = readJson(join(checkout, 'npm-packages/meteor-babel/package.json'));
      assert.equal(presetSpec, source.dependencies['babel-preset-meteor'], 'Registry preset in ' + consumer);
    } else {
      assert.ok(presetSpec.startsWith('file://'), 'Expected a packed preset in ' + consumer);
      const presetArchive = join(workspace, basename(presetSpec));
      const presetIntegrity = 'sha512-' + createHash('sha512').update(readFileSync(presetArchive)).digest('base64');
      const presetLock = consumer === cli
        ? cliLock.packages['node_modules/babel-preset-meteor']
        : atmosphereLock.dependencies['babel-preset-meteor'];
      assert.equal(presetLock.integrity, presetIntegrity, 'Local preset archive in ' + consumer);
    }
  }

  const legacy = join(scratch, 'output', 'bundle', 'programs', 'web.browser.legacy');
  const appJs = readJson(join(legacy, 'program.json')).manifest.find(entry => entry.path === 'app/app.js');
  assert.ok(appJs, 'Expected legacy app JavaScript in the build manifest');
  const code = readFileSync(join(legacy, appJs.path), 'utf8');
  assert.ok(code.includes('checkLegacyRuntime'), 'Expected the compiled client fixture');
  const helpers = [...code.matchAll(/["'](@babel\/runtime\/[^"']+)["']/g)].map(match => match[1]);
  assert.ok(helpers.length > 0, 'Expected legacy app code to import Babel runtime helpers');
  const requireFromApp = createRequire(join(app, 'package.json'));
  for (const helper of new Set(helpers)) requireFromApp.resolve(helper);
  console.log('Both consumers compiled with the packed checkout. The app runtime resolves its legacy helpers.');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

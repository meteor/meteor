import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { stagePackages } from '../../../npm-packages/meteor-babel/test/stage-packages.mjs';

// actions/checkout selects the PR merge commit. Its first parent is the base
// revision used to build this checkout, including after the base branch moves.
function changed(...paths) {
  const diff = spawnSync('git', [
    '-c', `safe.directory=${process.cwd().replaceAll('\\', '/')}`,
    'diff', '--quiet', 'HEAD^1', 'HEAD', '--', ...paths,
  ], { stdio: 'inherit' });
  if (diff.error) throw diff.error;
  if (diff.status !== 0 && diff.status !== 1) throw new Error('Could not compare the PR with its base');
  return diff.status === 1;
}

// npm excludes package-lock.json from published tarballs. Its own npm ci job
// tests that lock. Installing a local preset here would replace the registry
// version even on a PR that only changes the compiler.
const preset = 'npm-packages/babel-preset-meteor';
const useLocalPreset = changed(preset, ':(exclude)' + preset + '/package-lock.json');
const active = useLocalPreset || changed('npm-packages/meteor-babel', '.github/actions/prepare-checkout-babel');
appendFileSync(process.env.GITHUB_OUTPUT, `active=${active}\n`);
if (active) {
  const checkout = process.cwd();
  const scratch = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'meteor-babel-'));
  const windows = process.platform === 'win32';
  // Let the launcher install its native kit, then have Node exit before tools/index.js
  // can compile or cache any code with the published compiler.
  const bootstrap = { stdio: 'inherit', env: { ...process.env, TOOL_NODE_FLAGS: '--version' } };
  if (windows) {
    execFileSync('cmd.exe', ['/d', '/c', 'meteor.bat'], bootstrap);
  } else {
    execFileSync('./meteor', [], bootstrap);
  }
  const bundle = join(checkout, 'dev_bundle');
  const lib = join(bundle, 'lib');
  const bin = join(bundle, 'bin');
  const node = join(bin, windows ? 'node.exe' : 'node');
  const npm = join(lib, 'node_modules/npm/bin/npm-cli.js');
  const { compilerArchive, localVersion } = stagePackages(checkout, checkout, scratch, {
    npm: [node, npm], useLocalPreset,
  });
  const manifest = join(lib, 'package.json');
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
  const name = '@meteorjs/babel';
  assert.ok(pkg.dependencies[name], 'Expected the tool bundle to include the compiler');
  pkg.dependencies[name] = localVersion;
  writeFileSync(manifest, JSON.stringify(pkg, null, 2) + '\n');
  execFileSync(node, [npm, 'install', '--no-audit', '--no-fund'], {
    cwd: lib, stdio: 'inherit',
    env: { ...process.env, PATH: bin + delimiter + process.env.PATH, npm_config_nodedir: bundle },
  });
  const lock = JSON.parse(readFileSync(join(lib, 'package-lock.json'), 'utf8'));
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(compilerArchive)).digest('base64');
  assert.equal(lock.packages['node_modules/' + name].integrity, integrity, 'Expected the packed compiler in the CLI');
}

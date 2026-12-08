import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stagePackages } from './stage-packages.mjs';

const compiler = fileURLToPath(new URL('../', import.meta.url));
const source = resolve(compiler, '../..');
const [destination, presetOption] = process.argv.slice(2);
if (!destination || (presetOption && presetOption !== '--registry-preset') || process.argv.length > 4) {
  throw new Error('Usage: prepare-checkout.mjs <new-directory> [--registry-preset]');
}
const workspace = resolve(destination);
// Refuse an existing directory so local test pins cannot enter a release checkout.
mkdirSync(workspace);
const checkout = join(workspace, 'meteor');
const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: 'inherit' });

const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim();
run('git', ['clone', '--quiet', '--shared', '--no-checkout', source, checkout], workspace);
run('git', ['checkout', '--quiet', '--detach', revision], checkout);
run('git', ['submodule', 'update', '--init', 'packages/non-core/blaze'], checkout);

stagePackages(source, checkout, workspace, { useLocalPreset: presetOption !== '--registry-preset' });

// Give the test archive its own name so the launcher can only select the kit built here.
const launcher = join(checkout, 'meteor');
const script = readFileSync(launcher, 'utf8');
assert.match(script, /^BUNDLE_VERSION=\S+$/m);
writeFileSync(launcher, script.replace(/^BUNDLE_VERSION=(\S+)$/m, 'BUNDLE_VERSION=$1.local-babel'));
run('./scripts/generate-dev-bundle.sh', [], checkout);
run('./meteor', ['--help'], checkout);
console.log('Meteor with the local Babel compiler:', launcher);

'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { loadPackageGraph } = require('../package-graph');
const { planChange, renderSummary, CANARY_TEST_PACKAGE } = require('../plan');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const BOTH_ORDERS = ['changeStreams,polling', 'oplog,polling'];
const ALL_SUITES = [
  'test-packages',
  'test-ddp-transport',
  'test-tools',
  'windows-selftest',
  'e2e-tests',
  'e2e-accounts',
  'unit-tests',
  'docs',
];

const graph = loadPackageGraph(REPO_ROOT);

function plan(files, { base = 'devel', head = 'feature', labels = [], graph: planGraph = graph } = {}) {
  return planChange({ files, baseRef: base, headRef: head, labels }, planGraph);
}

function runningSuites(result) {
  return ALL_SUITES.filter((name) => result.suites[name].run);
}

function makeRepo(packages, otherFiles = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-test-'));
  for (const [name, source] of Object.entries(packages)) {
    fs.mkdirSync(path.join(root, 'packages', name), { recursive: true });
    fs.writeFileSync(path.join(root, 'packages', name, 'package.js'), source);
  }
  for (const [file, source] of Object.entries(otherFiles)) {
    fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), source);
  }
  return root;
}

function packageJs(name, { uses = [], weakUses = [], tests = [] } = {}) {
  return `
    Package.describe({ name: '${name}', version: '1.0.0' });
    Package.onUse((api) => {
      api.use(${JSON.stringify(uses)});
      api.use(${JSON.stringify(weakUses)}, { weak: true });
    });
    ${tests.length > 0 ? `Package.onTest((api) => { api.use(${JSON.stringify(tests)}); });` : ''}
  `;
}

test('every package.js in the repo loads', () => {
  const broken = [...graph.packages.values()].filter((info) => info.loadError);
  assert.deepEqual(broken.map((info) => `${info.dir}: ${info.loadError}`), []);
});

test('packageForFile picks the package that owns the file', () => {
  assert.equal(graph.packageForFile('packages/non-core/less/x.js'), 'less');
  assert.equal(graph.packageForFile('packages/mongo/lib/driver.js'), 'mongo');
  assert.equal(graph.packageForFile('packages/README.md'), null);
  assert.equal(graph.packageForFile('tools/cli/main.js'), null);
});

test('a mongo change does not select every test package through the harness', () => {
  const selected = graph.affectedTestPackages(['mongo']);
  const allTestPackages = [...graph.packages.values()].filter((info) => info.hasTests);
  assert.ok(selected.includes('mongo'));
  assert.ok(selected.includes('accounts-base'));
  assert.ok(!selected.includes(CANARY_TEST_PACKAGE));
  assert.ok(selected.length < allTestPackages.length / 2, `${selected.length} of ${allTestPackages.length}`);
});

test('a docs-only change runs only the docs suite', () => {
  const result = plan(['v3-docs/docs/api/accounts.md', 'guide/source/index.md']);
  assert.equal(result.full, null);
  assert.deepEqual(runningSuites(result), ['docs']);
  assert.match(result.suites.docs.reasons.join('\n'), /v3-docs/);
  assert.match(result.suites.docs.reasons.join('\n'), /guide/);
  assert.deepEqual(result.unclassified, []);
});

test('markdown outside the docs directories triggers nothing', () => {
  const result = plan(['packages/mongo/README.md', 'AGENTS.md', '.github/skills/ci-runners/SKILL.md', '.claude/settings.json']);
  assert.equal(result.full, null);
  assert.deepEqual(runningSuites(result), []);
  assert.deepEqual(result.unclassified, []);
});

test('a change to a workflow outside the registry triggers nothing', () => {
  const result = plan(['.github/workflows/check-code-style.yml', '.github/labels.yml']);
  assert.equal(result.full, null);
  assert.deepEqual(runningSuites(result), []);
  assert.deepEqual(result.unclassified, []);
});

test('an accounts-password change selects a few packages and skips the tooling suites', () => {
  const result = plan(['packages/accounts-password/password_server.js']);
  const { packages, reactivityOrders } = result.suites['test-packages'];
  assert.equal(result.full, null);
  assert.ok(packages.includes('accounts-password'));
  assert.ok(!packages.includes('mongo'));
  assert.ok(packages.length <= 10, packages.join(', '));
  assert.deepEqual(reactivityOrders, BOTH_ORDERS);
  assert.equal(result.suites['test-tools'].run, false);
  assert.equal(result.suites['test-ddp-transport'].run, false);
  assert.equal(result.suites['e2e-accounts'].run, true);
});

test('a package that nothing mongo-related depends on uses one reactivity order', () => {
  const result = plan(['packages/browser-policy/browser-policy.js']);
  assert.deepEqual(result.suites['test-packages'].packages, ['browser-policy']);
  assert.deepEqual(result.suites['test-packages'].reactivityOrders, ['changeStreams,polling']);
  assert.deepEqual(result.suites['test-tools'].files, ['run']);
});

test('the meteor package is an implicit dependency of every other package', () => {
  const allTestPackages = [...graph.packages.values()].filter((info) => info.hasTests).map((info) => info.name);
  assert.deepEqual(graph.affectedTestPackages(['meteor']), allTestPackages.sort());
});

test('a mongo change selects its dependents with both reactivity orders', () => {
  const result = plan(['packages/mongo/mongo_driver.js']);
  const { packages, reactivityOrders } = result.suites['test-packages'];
  assert.ok(packages.includes('mongo'));
  assert.ok(packages.includes('accounts-base'));
  assert.ok(!packages.includes(CANARY_TEST_PACKAGE));
  assert.deepEqual(reactivityOrders, BOTH_ORDERS);
  assert.match(result.suites['test-packages'].reasons.join('\n'), /packages\/mongo changed/);
});

test('a ddp-server change runs the ddp transport suite', () => {
  const result = plan(['packages/ddp-server/livedata_server.js']);
  assert.equal(result.suites['test-packages'].packages.includes('ddp-server'), true);
  assert.equal(result.suites['test-ddp-transport'].run, true);
});

test('the ddp transport suite also runs for its own files', () => {
  const result = plan(['scripts/ci/run-ddp-transport-tests.sh']);
  assert.equal(result.suites['test-ddp-transport'].run, true);
  assert.equal(result.suites['test-packages'].run, false);
});

test('a CLI change runs the tooling suites without package tests', () => {
  const result = plan(['tools/cli/commands.js']);
  assert.equal(result.full, null);
  assert.equal(result.suites['test-tools'].run, true);
  assert.equal(result.suites['windows-selftest'].run, false);
  assert.equal(result.suites['unit-tests'].run, true);
  assert.equal(result.suites['test-packages'].run, false);
  assert.deepEqual(result.suites['test-packages'].packages, []);
  assert.equal(result.suites['test-packages'].reactivityOrders, undefined);
  assert.match(result.suites['test-tools'].reasons.join('\n'), /tools\/cli\/commands\.js changed/);
});

test('a change to a package that registers a build plugin runs test-tools', () => {
  const result = plan(['packages/ecmascript/ecmascript.js']);
  assert.equal(result.suites['test-tools'].run, true);
  assert.match(result.suites['test-tools'].reasons.join('\n'), /packages\/ecmascript registers a build plugin/);
});

test('a package used by a build plugin runs test-tools', () => {
  const result = plan(['packages/babel-compiler/babel-compiler.js']);
  assert.equal(result.suites['test-tools'].run, true);
});

test('a package the CLI loads as an isopacket runs test-tools, transitively', () => {
  for (const file of ['packages/constraint-solver/constraint-solver.js', 'packages/logic-solver/logic-solver.js']) {
    const result = plan([file]);
    assert.equal(result.suites['test-tools'].run, true, file);
    assert.match(result.suites['test-tools'].reasons.join('\n'), /is loaded into the CLI as an isopacket/);
  }
});

test('a package a self-test app uses runs test-tools', () => {
  const result = plan(['packages/shell-server/main.js']);
  assert.equal(result.suites['test-tools'].run, true);
  assert.match(result.suites['test-tools'].reasons.join('\n'), /packages\/shell-server is used by a self-test app/);
});

test('an isopackets file without the ISOPACKETS list fails to load', () => {
  const root = makeRepo({ lib: packageJs('lib') });
  fs.mkdirSync(path.join(root, 'tools', 'tool-env'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tools', 'tool-env', 'isopackets.js'), 'export const OTHER = {};\n');
  assert.throws(() => loadPackageGraph(root), /no ISOPACKETS list/);
});

test('windows runs only on full plans, Windows scripts, its workflow and the platform: windows label', () => {
  assert.equal(plan(['packages/meteor/server_environment.js']).suites['windows-selftest'].run, false);
  assert.equal(plan(['tools/isobuild/bundler.js']).suites['windows-selftest'].run, false);
  assert.equal(plan(['.github/workflows/windows-selftest.yml']).suites['windows-selftest'].run, true);
  for (const file of ['scripts/windows/link-npm-bin-commands.js', 'scripts/generate-dev-bundle.ps1', 'scripts/npm.cmd', 'tools/tests/fake-mongod/fake-mongod.bat']) {
    const result = plan([file]);
    assert.equal(result.full, null, file);
    assert.equal(result.suites['windows-selftest'].run, true, file);
  }
  assert.equal(plan(['meteor.bat']).suites['windows-selftest'].run, true);
});

test('the platform: windows label adds windows to a selective plan', () => {
  const result = plan(['tools/isobuild/bundler.js'], { labels: ['platform: windows'] });
  assert.equal(result.full, null);
  assert.deepEqual(result.suites['windows-selftest'], { run: true, reasons: ['label platform: windows'] });
  assert.equal(result.suites['test-tools'].run, true);
  assert.equal(result.suites['test-packages'].run, false);
});

test('e2e and unit suites follow their workflow path filters', () => {
  for (const file of ['tools/e2e-tests/accounts.test.js', 'tools/e2e-tests/apps/accounts/server/main.js']) {
    assert.equal(plan([file]).suites['e2e-tests'].run, false, file);
    assert.equal(plan([file]).suites['e2e-accounts'].run, true, file);
  }
  assert.equal(plan(['tools/e2e-tests/helpers.js']).suites['e2e-tests'].run, true);
  assert.equal(plan(['tools/e2e-tests/helpers.js']).suites['e2e-accounts'].run, true);
  assert.equal(plan(['tools/static-assets/skel-react/package.json']).suites['e2e-tests'].run, true);
  assert.equal(plan(['packages/accounts-base/accounts_common.js']).suites['e2e-accounts'].run, true);
  assert.equal(plan(['packages/facebook-oauth/facebook_server.js']).suites['e2e-accounts'].run, true);
  assert.equal(plan(['packages/mongo/mongo_driver.js']).suites['e2e-accounts'].run, false);
});

test('changes to the planner plan a full run', () => {
  for (const file of ['scripts/ci/plan.js', 'scripts/ci/package-graph.js', '.github/workflows/ci-plan.yml']) {
    assert.deepEqual(runningSuites(plan([file])), ALL_SUITES, file);
  }
  assert.deepEqual(runningSuites(plan(['scripts/ci/__tests__/plan.node-test.js'])), ['unit-tests']);
});

test('test packages that weakly use a changed package are reported, not planned', () => {
  const root = makeRepo({
    autopublish: packageJs('autopublish', { tests: ['tinytest'] }),
    'accounts-base': packageJs('accounts-base', { weakUses: ['autopublish'], tests: ['tinytest'] }),
    insecure: packageJs('insecure', { weakUses: ['autopublish'] }),
  });
  const fixture = loadPackageGraph(root);
  const result = plan(['packages/autopublish/autopublish.js'], { graph: fixture });
  assert.deepEqual(result.suites['test-packages'].packages, ['autopublish']);
  assert.deepEqual(result.weakDependents, ['accounts-base']);
  assert.match(renderSummary(result), /Weak dependents not planned.*`accounts-base`/);
  assert.deepEqual(plan(['packages/autopublish/autopublish.js'], { graph: fixture, labels: ['ci: full'] }).weakDependents, []);
});

test('the test-packages workflow and harness packages select every package', () => {
  for (const file of ['.github/workflows/test-packages.yml', 'packages/tinytest/tinytest.js']) {
    const result = plan([file]);
    assert.equal(result.suites['test-packages'].packages, 'all', file);
    assert.deepEqual(result.suites['test-packages'].reactivityOrders, BOTH_ORDERS, file);
    assert.equal(result.suites['test-ddp-transport'].run, true, file);
  }
});

test('a release branch merging into devel runs everything', () => {
  const result = plan(['packages/base64/base64.js'], { base: 'devel', head: 'release-3.7' });
  assert.match(result.full, /release-3\.7/);
  assert.deepEqual(runningSuites(result), ALL_SUITES);
  assert.equal(result.suites['test-packages'].packages, 'all');
  assert.deepEqual(result.suites['test-packages'].reactivityOrders, BOTH_ORDERS);
});

test('a release branch targeting another base is not a full run', () => {
  assert.equal(plan(['packages/base64/base64.js'], { base: 'release-3.7', head: 'fix' }).full, null);
  assert.equal(plan(['packages/base64/base64.js'], { base: 'devel', head: 'my-release-fix' }).full, null);
  for (const head of ['release-bump-deps', 'release-3.7-fix', 'release-3.6.3-node-26.15.0']) {
    assert.equal(plan(['packages/base64/base64.js'], { base: 'devel', head }).full, null, head);
  }
  assert.match(plan(['packages/base64/base64.js'], { base: 'devel', head: 'release-3.6.3' }).full, /release-3\.6\.3/);
});

test('the ci: full label runs everything', () => {
  const result = plan(['packages/base64/base64.js'], { labels: ['bug', 'ci: full'] });
  assert.match(result.full, /ci: full/);
  assert.deepEqual(runningSuites(result), ALL_SUITES);
});

test('changes to the launcher or the dev bundle scripts run everything', () => {
  for (const file of ['meteor', 'meteor.bat', 'scripts/generate-dev-bundle.sh', 'scripts/dev-bundle-tool-package.js']) {
    const result = plan([file]);
    assert.ok(result.full, file);
    assert.deepEqual(result.unclassified, [], file);
    assert.deepEqual(runningSuites(result), ALL_SUITES, file);
  }
});

test('the Capacitor companion selects its unit and web lifecycle checks', () => {
  const result = plan(['npm-packages/meteor-capacitor/index.js']);
  assert.equal(result.full, null);
  assert.equal(result.suites['unit-tests'].run, true);
  assert.equal(result.suites['e2e-tests'].run, true);
});

test('the Tauri package selects the native target unit tests', () => {
  const result = plan(['packages/tauri/targets.js']);
  assert.equal(result.full, null);
  assert.equal(result.suites['unit-tests'].run, true);
});

test('files that no rule claims force a full run', () => {
  for (const file of ['some-new-root-file.txt', 'packages/not-a-package/index.js', 'npm-packages/some-new-package/index.js']) {
    const result = plan(['docs/source/index.md', file]);
    assert.equal(result.full, 'unclassified files', file);
    assert.deepEqual(result.unclassified, [file]);
    assert.deepEqual(runningSuites(result), ALL_SUITES, file);
  }
});

test('a rename counts both the old and the new path', () => {
  const result = plan(['packages/accounts-password/old.js', 'packages/email/new.js']);
  const { packages } = result.suites['test-packages'];
  assert.ok(packages.includes('accounts-password'));
  assert.ok(packages.includes('email'));
});

test('a harness-reachable package without tests runs the canary package', () => {
  const root = makeRepo({
    tinytest: packageJs('tinytest', { uses: ['ddp'] }),
    ddp: packageJs('ddp'),
    [CANARY_TEST_PACKAGE]: packageJs(CANARY_TEST_PACKAGE, { tests: ['tinytest'] }),
  });
  const fixture = loadPackageGraph(root);
  const result = plan(['packages/ddp/client.js'], { graph: fixture });
  assert.deepEqual(result.suites['test-packages'].packages, [CANARY_TEST_PACKAGE]);
  assert.match(result.suites['test-packages'].reasons.join('\n'), /canary/);
});

test('a changed package whose package.js fails to load selects every package', () => {
  const root = makeRepo({
    broken: 'Package.describe({ name: "broken" }); throw new Error("boom");',
    [CANARY_TEST_PACKAGE]: packageJs(CANARY_TEST_PACKAGE, { tests: ['tinytest'] }),
  });
  const fixture = loadPackageGraph(root);
  const result = plan(['packages/broken/server.js'], { graph: fixture });
  assert.equal(result.suites['test-packages'].packages, 'all');
  assert.match(result.suites['test-packages'].reasons.join('\n'), /packages\/broken\/package\.js failed to load: boom/);
});

test('weak uses do not create dependencies', () => {
  const root = makeRepo({
    lib: packageJs('lib'),
    app: `
      Package.describe({ name: 'app' });
      Package.onUse((api) => { api.use('lib', { weak: true }); });
      Package.onTest((api) => { api.use('tinytest'); });
    `,
  });
  assert.deepEqual(loadPackageGraph(root).affectedTestPackages(['lib']), []);
});

test('the summary shows the decision, the table and unclassified files', () => {
  const summary = renderSummary(plan(['packages/mongo/mongo_driver.js', 'some-new-root-file.txt']));
  assert.match(summary, /\*\*Full run\.\*\* unclassified files/);
  assert.match(summary, /\| test-packages \| run \|/);
  assert.match(summary, /some-new-root-file\.txt/);

  const selective = renderSummary(plan(['packages/mongo/mongo_driver.js']));
  assert.match(selective, /\*\*Selective run\.\*\*/);
  assert.match(selective, /\*\*Test packages \(\d+\)\.\*\*/);
});

test('the CLI reads files from stdin and prints the plan as JSON', () => {
  const result = spawnSync(process.execPath, [
    path.join(__dirname, '..', 'plan.js'), '--base', 'devel', '--head', 'feature', '--label', 'ci: full', '--files', '-',
  ], { input: 'docs/source/index.md\n', encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(JSON.parse(result.stdout).full, /ci: full/);
});

test('the CLI exits with a usage error when arguments are missing', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'plan.js'), '--base', 'devel'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--head is required/);
});

test('a shell-server change selects the self-test files that use it, not all of them', () => {
  const { run, files } = plan(['packages/shell-server/main.js']).suites['test-tools'];
  assert.equal(run, true);
  assert.ok(Array.isArray(files));
  assert.ok(files.includes('shell-tests'));
  assert.ok(!files.includes('ddp-heartbeat'));
  assert.deepEqual(files, [...files].sort());
});

test('the CLI core and the constraint solver select every self-test file', () => {
  for (const file of ['packages/constraint-solver/constraint-solver.js', 'tools/cli/commands.js', 'packages/meteor/server_environment.js']) {
    assert.equal(plan([file]).suites['test-tools'].files, 'all', file);
  }
  assert.equal(plan(['scripts/ci/build-test-matrix.js']).suites['test-tools'].files, 'all');
  assert.equal(plan(['packages/base64/base64.js'], { labels: ['ci: full'] }).suites['test-tools'].files, 'all');
});

test('a self-test file selects only itself', () => {
  assert.deepEqual(plan(['tools/tests/shell-tests.js']).suites['test-tools'].files, ['shell-tests']);
  assert.equal(plan(['tools/tests/old/cli-test.sh']).suites['test-tools'].files, 'all');
});

test('a self-test fixture selects the files that name it', () => {
  const { files } = plan(['tools/tests/apps/shell/server/main.js']).suites['test-tools'];
  const users = graph.selfTestFiles.filter((test) => test.unbounded || test.fixtures.includes('shell')).map((test) => test.file);
  assert.ok(users.includes('shell-tests'));
  assert.deepEqual(files, users);
});

test('accounts-password is not named by any self-test file', () => {
  assert.deepEqual(plan(['packages/accounts-password/password_server.js']).suites['test-tools'].files, []);
});

test('every self-test file has a closure, and only some are unbounded', () => {
  const unbounded = graph.selfTestFiles.filter((test) => test.unbounded);
  assert.ok(unbounded.length > 0 && unbounded.length < graph.selfTestFiles.length / 2);
  assert.ok(graph.selfTestFiles.every((test) => test.packages instanceof Set && test.packages.size > 0));
  assert.ok(unbounded.every((test) => typeof test.unbounded === 'string'));
  assert.ok(graph.selfTestFiles.find((test) => test.file === 'old').unbounded);
});

test('self-test files are bounded by the packages they name, fixtures use, and commands load', () => {
  const lib = (name, uses = []) => packageJs(name, { uses });
  const define = (body) => `selftest.define('t', async () => { ${body} });`;
  const root = makeRepo({
    'lib-a': lib('lib-a', ['lib-deep']),
    'lib-deep': lib('lib-deep'),
    'lib-b': lib('lib-b'),
    'lib-app': lib('lib-app'),
    'lib-local': lib('lib-local'),
    'lib-skel': lib('lib-skel'),
    'lib-warehouse': lib('lib-warehouse'),
    'lib-unused': lib('lib-unused'),
  }, {
    'tools/tests/literal.js': define('s.run("add", "lib-a@1.0.0, lib-b");'),
    'tools/tests/fixture.js': define('await s.createApp("app", "demo");'),
    'tools/tests/apps/demo/.meteor/packages': 'lib-app # comment\n',
    'tools/tests/apps/demo/packages/local/package.js': packageJs('lib-local', { uses: ['lib-local'] }),
    'tools/tests/creates.js': define('s.run("create", "app");'),
    'tools/static-assets/skel-x/.meteor/packages': 'lib-skel@1.0.0\n',
    'tools/tests/warehouse.js': define('new Sandbox({ warehouse: { v1: {} } });'),
    'tools/tests/dynamic.js': define('await s.createApp("app", "caching-" + name);'),
    'tools/tests/helper.js': 'module.exports = {};',
  });
  const fixture = loadPackageGraph(root);
  const byFile = Object.fromEntries(fixture.selfTestFiles.map((test) => [test.file, test]));

  assert.deepEqual(fixture.selfTestFiles.map((test) => test.file), ['creates', 'dynamic', 'fixture', 'literal', 'warehouse']);
  assert.deepEqual([...byFile.literal.packages].filter((name) => name.startsWith('lib')).sort(), ['lib-a', 'lib-b', 'lib-deep']);
  assert.deepEqual(byFile.fixture.fixtures, ['demo']);
  assert.ok(byFile.fixture.packages.has('lib-app'));
  assert.ok(byFile.fixture.packages.has('lib-local'));
  assert.ok(!byFile.fixture.packages.has('lib-a'));
  assert.ok(byFile.creates.packages.has('lib-skel'));
  assert.equal(byFile.warehouse.unbounded, 'builds a test warehouse');
  assert.equal(byFile.dynamic.unbounded, 'picks a fixture at run time');
  assert.equal(byFile.literal.unbounded, null);

  const selected = (file) => plan([file], { graph: fixture }).suites['test-tools'];
  assert.deepEqual(selected('packages/lib-deep/x.js').files, ['literal']);
  assert.match(selected('packages/lib-deep/x.js').reasons.join('\n'), /packages\/lib-deep is used by 1 self-test files/);
  assert.deepEqual(selected('packages/lib-local/x.js').files, ['fixture']);
  assert.equal(selected('packages/lib-unused/x.js').run, false);
  assert.deepEqual(selected('packages/lib-app/x.js').files, ['dynamic', 'fixture', 'warehouse']);
  assert.deepEqual(selected('tools/unit-tests/x.js').files, ['dynamic', 'warehouse']);
  assert.deepEqual(selected('tools/tests/apps/demo/x.js').files, ['dynamic', 'fixture', 'warehouse']);
});

test('the summary lists the selected self-test files', () => {
  const total = graph.selfTestFiles.length;
  assert.match(renderSummary(plan(['packages/shell-server/main.js'])), new RegExp(`\\*\\*Self-test files \\(\\d+ of ${total}\\)\\.\\*\\* .*\`shell-tests\``));
  assert.doesNotMatch(renderSummary(plan(['tools/cli/commands.js'])), /Self-test files/);
  assert.doesNotMatch(renderSummary(plan(['packages/accounts-password/a.js'])), /Self-test files/);
});

test('a package submodule that is not checked out fails the graph load', () => {
  const gitmodules = '[submodule "packages/non-core/blaze"]\n\tpath = packages/non-core/blaze\n\turl = https://example.com/blaze.git\n'
    + '[submodule "npm-packages/other"]\n\tpath = npm-packages/other\n\turl = https://example.com/other.git\n';
  const root = makeRepo({ lib: packageJs('lib') }, { '.gitmodules': gitmodules });
  fs.mkdirSync(path.join(root, 'packages', 'non-core', 'blaze'), { recursive: true });
  assert.throws(() => loadPackageGraph(root), /git submodule update --init packages\/non-core\/blaze/);

  fs.mkdirSync(path.join(root, 'packages', 'non-core', 'blaze', 'blaze-html'), { recursive: true });
  fs.writeFileSync(path.join(root, 'packages', 'non-core', 'blaze', 'blaze-html', 'package.js'), packageJs('blaze-html'));
  assert.ok(loadPackageGraph(root).packages.has('blaze-html'));
});

test('files the CLI never loads select only the unbounded self-test files', () => {
  const unbounded = graph.selfTestFiles.filter((test) => test.unbounded).map((test) => test.file).sort();
  for (const file of ['tools/unit-tests/rspack.test.js', 'tools/native-tests/a.sh', 'tools/modern-tests/a.js', 'tools/cli/git-clone.test.js', 'tools/fs/a.test.ts']) {
    assert.deepEqual(plan([file]).suites['test-tools'].files, unbounded, file);
  }
  const unit = plan(['tools/unit-tests/rspack.test.js']).suites['unit-tests'];
  assert.equal(unit.run, true);
});

test('a skeleton change still selects every self-test file', () => {
  assert.equal(plan(['tools/static-assets/skel-blaze/package.json']).suites['test-tools'].files, 'all');
});

test('a rule that selects no file gives no reason', () => {
  const decision = plan(['packages/accounts-password/a.js']).suites['test-tools'];
  assert.equal(decision.run, false);
  assert.deepEqual(decision.reasons, []);
  assert.match(renderSummary(plan(['packages/accounts-password/a.js'])), /\| test-tools \| skip \| no relevant changes \|/);
});

test('a self-test file selects the packages it names, with paths and flags split out', () => {
  const run = (changed) => plan([changed]).suites['test-tools'].files;
  assert.ok(run('packages/accounts-base/package.js').includes('package-tests'));
  assert.ok(run('packages/browser-policy-content/x.js').includes('run'));
  const files = run('packages/test-server-tests-in-console-once/server.js');
  assert.ok(files.includes('command-line'));
});

test('a self-test fixture also selects the files that pick fixtures or build warehouses', () => {
  assert.ok(plan(['tools/tests/apps/caching-less/x.js']).suites['test-tools'].files.includes('compiler-plugins'));
  assert.ok(plan(['tools/tests/apps/test-eagerly-load/imports/foo.test.js']).suites['test-tools'].files.includes('test-modes'));
});

test('files the CLI never loads select exactly the unbounded self-test files', () => {
  const unbounded = graph.selfTestFiles.filter((test) => test.unbounded).map((test) => test.file).sort();
  const { files } = plan(['tools/unit-tests/jest.config.js']).suites['test-tools'];
  assert.deepEqual(files, unbounded);
  assert.ok(files.includes('create') && files.includes('update-tests'));
});

test('a shell-server change keeps shell-tests and still skips ddp-heartbeat', () => {
  const { files } = plan(['packages/shell-server/main.js']).suites['test-tools'];
  assert.ok(files.includes('shell-tests'));
  assert.ok(!files.includes('ddp-heartbeat'));
});

test('a package no self-test file or CLI path reaches selects nothing', () => {
  assert.deepEqual(plan(['packages/accounts-password/password_server.js']).suites['test-tools'].files, []);
});

test('self-test parsing finds packages in flags and escapes, and spots warehouses and templates', () => {
  const lib = (name) => packageJs(name);
  const define = (body) => `selftest.define('t', async () => { ${body} });`;
  const root = makeRepo({
    'lib-flag': lib('lib-flag'),
    'lib-dots': lib('lib-dots'),
    'lib-line': lib('lib-line'),
    'lib-other': lib('lib-other'),
  }, {
    'tools/tests/flag.js': define('s.run("test-packages", "--driver-package=lib-flag");'),
    'tools/tests/dots.js': define('s.run("add", "lib-dots...");'),
    'tools/tests/lines.js': define('s.read("lib-line\\nlib-other\\tdone");'),
    'tools/tests/sandboxed.js': define('const sb = new selftest.Sandbox({ warehouse: { v1: {} } });'),
    'tools/tests/options.js': define('const sb = new Sandbox(opts); const warehouse = 1;'),
    'tools/tests/template.js': define('await s.createApp("app", `caching-${name}`);'),
    'tools/tests/literal-template.js': define('await s.createApp("app", `caching-less`);'),
  });
  const fixture = loadPackageGraph(root);
  const byFile = Object.fromEntries(fixture.selfTestFiles.map((test) => [test.file, test]));
  assert.ok(byFile.flag.packages.has('lib-flag'));
  assert.ok(byFile.dots.packages.has('lib-dots'));
  assert.ok(byFile.lines.packages.has('lib-line') && byFile.lines.packages.has('lib-other'));
  assert.equal(byFile.sandboxed.unbounded, 'builds a test warehouse');
  assert.equal(byFile.options.unbounded, 'builds a test warehouse');
  assert.equal(byFile.template.unbounded, 'picks a fixture at run time');
  assert.equal(byFile['literal-template'].unbounded, null);
});

test('a graph with no self-test files plans every tools change as all', () => {
  const root = makeRepo({
    plug: `Package.describe({ name: 'plug' }); Package.registerBuildPlugin({ name: 'p' });`,
    plain: packageJs('plain'),
  });
  const bare = loadPackageGraph(root);
  assert.equal(bare.selfTestFiles.length, 0);
  const selected = (file) => plan([file], { graph: bare }).suites['test-tools'];
  assert.equal(selected('tools/cli/x.js').files, 'all');
  assert.equal(selected('tools/unit-tests/x.js').files, 'all');
  assert.equal(selected('packages/plug/x.js').files, 'all');
  assert.equal(selected('packages/plain/x.js').run, false);
});

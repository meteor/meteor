#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { loadPackageGraph, HARNESS_PACKAGES } = require('./package-graph');

/** @typedef {import('./package-graph').PackageGraph} PackageGraph */
/** @typedef {'test-packages'|'test-ddp-transport'|'test-tools'|'windows-selftest'|'e2e-tests'|'e2e-accounts'|'unit-tests'|'docs'} SuiteName */
/** @typedef {{ files: string[], baseRef: string, headRef: string, labels: string[] }} Change */
/** @typedef {{ run: boolean, reasons: string[], packages?: string[]|'all', reactivityOrders?: string[], files?: string[]|'all', totalFiles?: number }} SuiteDecision */
/** @typedef {{ full: string|null, suites: Record<SuiteName, SuiteDecision>, unclassified: string[], weakDependents: string[] }} Plan */

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const CANARY_TEST_PACKAGE = 'base64';
const DEFAULT_REACTIVITY_ORDER = 'changeStreams,polling';
const MONGO_REACTIVITY_ORDERS = [DEFAULT_REACTIVITY_ORDER, 'oplog,polling'];
const FULL_RUN_LABEL = 'ci: full';
const WINDOWS_LABEL = 'platform: windows';
const RELEASE_BRANCH = /^release-\d+\.\d+(?:\.\d+)?$/;
const CORE_TOOLING_PACKAGES = new Set([
  'meteor',
  'meteor-tool',
  'modules',
  'modules-runtime',
  'dynamic-import',
  'tools-core',
]);
const DDP_TRANSPORT_PACKAGES = ['ddp-server', 'ddp-client', 'socket-stream-client'];

const TEST_PACKAGES_WORKFLOW = '.github/workflows/test-packages.yml';
const FULL_RUN_FILES = [
  'meteor',
  'meteor.bat',
  'scripts/build-dev-bundle-common.sh',
  'scripts/generate-dev-bundle.sh',
  'scripts/dev-bundle-*',
  'scripts/ci/plan.js',
  'scripts/ci/package-graph.js',
  '.github/workflows/ci-plan.yml',
];

const IGNORED_FILES = [
  '**/*.md',
  '!docs/**',
  '!guide/**',
  '!v3-docs/docs/**',
  'LICENSE*',
  'LICENSES/**',
  '.github/ISSUE_TEMPLATE/**',
  '.github/skills/**',
  '.claude/**',
  '.github/labels.yml',
];

const FILES_OUTSIDE_SUITES = [
  '.github/workflows/*.yml',
  '.github/scripts/**',
  '.github/labeler.yml',
  '.github/actionlint.yaml',
  '.github/dependabot.yml',
  '.github/CODEOWNERS',
  '.coderabbit.yaml',
  '.fmtignore',
  '.oxlintignore',
  '.oxlintrc.json',
  'tsconfig*.json',
  'npm-packages/cordova-plugin-meteor-webapp/**',
  'npm-packages/eslint-plugin-meteor/**',
  'npm-packages/meteor-babel/**',
  'npm-packages/meteor-installer/**',
  'npm-packages/meteor-node-stubs/**',
];

const globCache = new Map();

function globToRegExp(glob) {
  if (!globCache.has(glob)) {
    let source = '';
    for (let i = 0; i < glob.length; i++) {
      const char = glob[i];
      if (char === '*' && glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          source += '(?:.*/)?';
          i += 2;
        } else {
          source += '.*';
          i += 1;
        }
      } else if (char === '*') {
        source += '[^/]*';
      } else {
        source += char.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
      }
    }
    globCache.set(glob, new RegExp(`^${source}$`));
  }
  return globCache.get(glob);
}

// Like a workflow `paths:` filter, the last matching pattern wins.
function matchesFilter(patterns, file) {
  let matched = false;
  for (const pattern of patterns) {
    const negated = pattern.startsWith('!');
    if (globToRegExp(negated ? pattern.slice(1) : pattern).test(file)) {
      matched = !negated;
    }
  }
  return matched;
}

function describeFiles(files, limit = 3) {
  const shown = files.slice(0, limit).join(', ');
  const rest = files.length - limit;
  return rest > 0 ? `${shown} and ${rest} more files changed` : `${shown} changed`;
}

function decide(reasons, extra) {
  return { run: reasons.length > 0, reasons, ...extra };
}

function filterSuite(name, workflow, paths) {
  return {
    name,
    ownFiles: [workflow],
    claims: (file) => matchesFilter(paths, file),
    select(change) {
      const hits = change.files.filter((file) => matchesFilter(paths, file));
      return decide(hits.length > 0 ? [describeFiles(hits)] : []);
    },
  };
}

function cliPackageKinds(graph) {
  const kinds = new Map();
  for (const name of graph.runtimeClosure(graph.selfTestAppRoots)) {
    kinds.set(name, 'is used by a self-test app');
  }
  for (const name of graph.runtimeClosure(graph.isopacketRoots)) {
    kinds.set(name, 'is loaded into the CLI as an isopacket');
  }
  for (const name of CORE_TOOLING_PACKAGES) kinds.set(name, 'is core CLI tooling');
  const pluginPackages = [...graph.packages.values()].filter((info) => info.registersPlugin);
  const pluginDependencies = graph.runtimeClosure(pluginPackages.flatMap((info) => [...info.pluginUses]));
  for (const name of pluginDependencies) {
    kinds.set(name, 'is used by a build plugin');
  }
  for (const info of pluginPackages) {
    kinds.set(info.name, 'registers a build plugin');
  }
  return kinds;
}

const ALL_TEST_PACKAGES = { packages: 'all', reactivityOrders: MONGO_REACTIVITY_ORDERS };

function selectTestPackages({ graph, files, changedPackages }) {
  const infos = changedPackages.map((name) => graph.packages.get(name));
  const everything = [
    ...infos.filter((info) => HARNESS_PACKAGES.has(info.name))
      .map((info) => `${info.dir} is part of the test harness`),
    ...infos.filter((info) => info.loadError)
      .map((info) => `${info.dir}/package.js failed to load: ${info.loadError}`),
    ...(files.includes(TEST_PACKAGES_WORKFLOW) ? [`${TEST_PACKAGES_WORKFLOW} changed`] : []),
  ];
  if (everything.length > 0) {
    return { run: true, reasons: everything, ...ALL_TEST_PACKAGES };
  }

  const selected = new Set(graph.affectedTestPackages(changedPackages));
  const reasons = infos.map((info) => `${info.dir} changed`);

  const harnessReachable = graph.runtimeClosure(HARNESS_PACKAGES);
  if (selected.size === 0 && changedPackages.some((name) => harnessReachable.has(name))) {
    selected.add(CANARY_TEST_PACKAGE);
    reasons.push(`loaded by the test harness, running canary ${CANARY_TEST_PACKAGE}`);
  } else if (selected.size === 0 && infos.length > 0) {
    reasons.push('no test package depends on it');
  }

  const packages = [...selected].sort();
  if (packages.length === 0) {
    return { run: false, reasons, packages };
  }
  const mongoDependents = new Set(graph.affectedTestPackages(['mongo']));
  const needsBothOrders = packages.some((name) => mongoDependents.has(name));
  return {
    run: true,
    reasons,
    packages,
    reactivityOrders: needsBothOrders ? MONGO_REACTIVITY_ORDERS : [DEFAULT_REACTIVITY_ORDER],
  };
}

const TEST_PACKAGES = {
  name: 'test-packages',
  ownFiles: [TEST_PACKAGES_WORKFLOW],
  whenFull: ALL_TEST_PACKAGES,
  claims: (file, { graph }) => graph.packageForFile(file) !== null,
  select: (change, { packageDecision }) => packageDecision,
};

const DDP_TRANSPORT_FILES = [
  '.github/workflows/test-ddp-transport.yml',
  'scripts/ci/run-ddp-transport-tests.sh',
  'scripts/ci/__tests__/test-in-console.node-test.js',
];

const TEST_DDP_TRANSPORT = {
  name: 'test-ddp-transport',
  ownFiles: DDP_TRANSPORT_FILES,
  claims: () => false,
  select(change, { packageDecision }) {
    const { packages } = packageDecision;
    const selected = packages === 'all' ? DDP_TRANSPORT_PACKAGES : DDP_TRANSPORT_PACKAGES.filter((name) => (packages || []).includes(name));
    const reasons = selected.map((name) => `${name} tests are selected`);
    const own = change.files.filter((file) => matchesFilter(DDP_TRANSPORT_FILES, file));
    if (own.length > 0) reasons.push(describeFiles(own));
    return decide(reasons);
  },
};

const TEST_TOOLS_FILES = [
  '.github/workflows/test-tools.yml',
  'scripts/ci/build-test-matrix*.js',
  'scripts/ci/run-selftest-ci.sh',
  'scripts/ci/test-tools-cache-keys.test.js',
  'scripts/ci/copy-dev-bundle.test.js',
];
const TOOLS_FILES = ['tools/**', '!tools/e2e-tests/**'];

const SELF_TESTS_DIR = 'tools/tests/';
const SELF_TEST_FIXTURE = /^tools\/tests\/(?:apps|packages)\/([^/]+)\//;
const SELF_TEST_FILE = /^tools\/tests\/([^/]+)\.js$/;

// Building a test warehouse transpiles every tools/**/*.js outside tools/tests, so only unbounded files see these.
const NOT_LOADED_BY_CLI = [
  'tools/unit-tests/**',
  'tools/native-tests/**',
  'tools/modern-tests/**',
  'tools/**/*.test.js',
  'tools/**/*.test.ts',
];

function unionFiles(selections) {
  if (selections.includes('all')) return 'all';
  return [...new Set(selections.flat())].sort();
}

function toolsFileSelection(file, graph) {
  if (graph.selfTestFiles.length === 0) return 'all';
  if (file.startsWith(SELF_TESTS_DIR)) {
    const own = SELF_TEST_FILE.exec(file);
    if (own && graph.selfTestFiles.some((test) => test.file === own[1])) return [own[1]];
    const fixture = SELF_TEST_FIXTURE.exec(file);
    if (!fixture) return 'all';
    return graph.selfTestFiles.filter((test) => test.unbounded || test.fixtures.includes(fixture[1])).map((test) => test.file);
  }
  if (matchesFilter(NOT_LOADED_BY_CLI, file)) return graph.selfTestFiles.filter((test) => test.unbounded).map((test) => test.file);
  return 'all';
}

const isSelected = (files) => files === 'all' || files.length > 0;

// Each rule returns the self-test files it selects and why; no files, no reasons.
const TEST_TOOLS_RULES = [
  (change, { graph }) => {
    const hits = change.files
      .filter((file) => matchesFilter(TOOLS_FILES, file))
      .map((file) => ({ file, files: toolsFileSelection(file, graph) }))
      .filter((hit) => isSelected(hit.files));
    const reasons = hits.length > 0 ? [describeFiles(hits.map((hit) => hit.file))] : [];
    return { files: unionFiles(hits.map((hit) => hit.files)), reasons };
  },
  (change, { graph, changedPackages }) => {
    const kinds = cliPackageKinds(graph);
    const parts = changedPackages.map((name) => {
      const info = graph.packages.get(name);
      const kind = kinds.get(name);
      if (CORE_TOOLING_PACKAGES.has(name) || (graph.selfTestFiles.length === 0 && kind)) {
        return { files: 'all', reasons: [`${info.dir} ${kind || 'is core CLI tooling'}`] };
      }
      const files = graph.selfTestFiles
        .filter((test) => test.packages.has(name) || (test.unbounded && kind))
        .map((test) => test.file);
      if (files.length === 0) return { files, reasons: [] };
      return { files, reasons: [kind ? `${info.dir} ${kind}` : `${info.dir} is used by ${files.length} self-test files`] };
    });
    return { files: unionFiles(parts.map((part) => part.files)), reasons: parts.flatMap((part) => part.reasons) };
  },
  (change) => {
    const own = change.files.filter((file) => matchesFilter(TEST_TOOLS_FILES, file));
    return own.length > 0 ? { files: 'all', reasons: [describeFiles(own)] } : { files: [], reasons: [] };
  },
];

const TEST_TOOLS = {
  name: 'test-tools',
  ownFiles: TEST_TOOLS_FILES,
  whenFull: { files: 'all' },
  claims: (file) => matchesFilter(TOOLS_FILES, file),
  select(change, context) {
    const hits = TEST_TOOLS_RULES.map((rule) => rule(change, context));
    const total = context.graph.selfTestFiles.length;
    const union = unionFiles(hits.map((hit) => hit.files));
    const files = union !== 'all' && total > 0 && union.length === total ? 'all' : union;
    return {
      run: isSelected(files),
      reasons: hits.flatMap((hit) => hit.reasons),
      files,
      totalFiles: total,
    };
  },
};

const WINDOWS_FILES = [
  '.github/workflows/windows-selftest.yml',
  'scripts/windows/**',
  '**/*.ps1',
  '**/*.bat',
  '**/*.cmd',
];

const WINDOWS_SELFTEST = {
  name: 'windows-selftest',
  ownFiles: ['.github/workflows/windows-selftest.yml'],
  claims: (file) => matchesFilter(WINDOWS_FILES, file),
  select(change) {
    const hits = change.files.filter((file) => matchesFilter(WINDOWS_FILES, file));
    return decide([
      ...(hits.length > 0 ? [describeFiles(hits)] : []),
      ...(change.labels.includes(WINDOWS_LABEL) ? [`label ${WINDOWS_LABEL}`] : []),
    ]);
  },
};

const E2E_TESTS = filterSuite('e2e-tests', '.github/workflows/e2e-tests.yml', [
  'meteor',
  'package.json',
  'package-lock.json',
  'tools/cli/**',
  'tools/e2e-tests/**',
  '!tools/e2e-tests/accounts.test.js',
  '!tools/e2e-tests/apps/accounts/**',
  '!tools/e2e-tests/helpers/accounts-helpers.js',
  'packages/rspack/**',
  'packages/rstest/**',
  'packages/tools-core/**',
  'packages/babel-compiler/**',
  'packages/meteor-tool/**',
  'packages/test-in-browser/**',
  'npm-packages/meteor-rspack/**',
  'npm-packages/meteor-rstest/**',
  'tools/runners/**',
  'tools/tool-env/**',
  'tools/isobuild/**',
  'scripts/dev-bundle-tool-package.js',
  'tools/fs/safe-watcher.ts',
  'tools/static-assets/skel-**',
  '.github/workflows/e2e-tests.yml',
  '.github/actions/prepare-e2e/**',
]);

const E2E_ACCOUNTS = filterSuite('e2e-accounts', '.github/workflows/e2e-accounts.yml', [
  'meteor',
  'package.json',
  'package-lock.json',
  'packages/accounts-*/**',
  'packages/oauth*/**',
  'packages/*-oauth/**',
  'packages/service-configuration/**',
  'packages/url/**',
  'tools/e2e-tests/package*.json',
  'tools/e2e-tests/jest*.js',
  'tools/e2e-tests/helpers.js',
  'tools/e2e-tests/test-groups.js',
  'tools/e2e-tests/scripts/**',
  'tools/e2e-tests/accounts.test.js',
  'tools/e2e-tests/apps/accounts/**',
  'tools/e2e-tests/helpers/accounts-helpers.js',
  '.github/workflows/e2e-accounts.yml',
  '.github/actions/prepare-e2e/**',
]);

const UNIT_TESTS = filterSuite('unit-tests', '.github/workflows/unit-tests.yml', [
  'tools/**',
  'scripts/**',
  'npm-packages/meteor-rspack/**',
  'packages/rspack/**',
  'packages/tools-core/**',
  'packages/rstest/**',
  'packages/babel-compiler/**',
  'npm-packages/meteor-rstest/**',
  'packages/dynamic-import/**',
  'packages/modules-runtime/package.js',
  'package.json',
  'package-lock.json',
  '.github/workflows/unit-tests.yml',
  '.github/workflows/cleanup-runners.yml',
  '.github/scripts/run-self-hosted-runner-cleanup.js',
]);

const DOCS_WORKFLOWS = [
  { name: 'v3-docs', paths: ['v3-docs/docs/**', '.github/workflows/v3-docs.yml'] },
  { name: 'docs', paths: ['docs/**/*'] },
  { name: 'guide', paths: ['guide/**/*'] },
];
const DOCS_DIRECTORIES = ['docs/**', 'guide/**', 'v3-docs/**'];

const DOCS = {
  name: 'docs',
  ownFiles: ['.github/workflows/docs.yml', '.github/workflows/guide.yml', '.github/workflows/v3-docs.yml'],
  claims: (file) => matchesFilter(DOCS_DIRECTORIES, file),
  select(change) {
    const reasons = [];
    for (const { name, paths } of DOCS_WORKFLOWS) {
      const hits = change.files.filter((file) => matchesFilter(paths, file));
      if (hits.length > 0) reasons.push(`${describeFiles(hits)} (${name})`);
    }
    return decide(reasons);
  },
};

const SUITES = [
  TEST_PACKAGES,
  TEST_DDP_TRANSPORT,
  TEST_TOOLS,
  WINDOWS_SELFTEST,
  E2E_TESTS,
  E2E_ACCOUNTS,
  UNIT_TESTS,
  DOCS,
];

function fullRunReason(change, files, unclassified) {
  if (change.baseRef === 'devel' && RELEASE_BRANCH.test(change.headRef)) {
    return `${change.headRef} merges into devel`;
  }
  if (change.labels.includes(FULL_RUN_LABEL)) {
    return `label ${FULL_RUN_LABEL}`;
  }
  const trigger = files.filter((file) => matchesFilter(FULL_RUN_FILES, file));
  if (trigger.length > 0) {
    return describeFiles(trigger);
  }
  return unclassified.length > 0 ? 'unclassified files' : null;
}

/**
 * @param {Change} change
 * @param {PackageGraph} graph
 * @returns {Plan}
 */
function planChange(change, graph) {
  const allFiles = [...new Set(change.files.map((file) => file.trim()).filter(Boolean))];
  const files = allFiles.filter((file) => !matchesFilter(IGNORED_FILES, file));

  const unclassified = files.filter((file) => !matchesFilter([...FILES_OUTSIDE_SUITES, ...FULL_RUN_FILES], file)
    && !SUITES.some((suite) => matchesFilter(suite.ownFiles, file) || suite.claims(file, { graph })));

  const full = fullRunReason(change, allFiles, unclassified);
  const changedPackages = [...new Set(files.map((file) => graph.packageForFile(file)).filter(Boolean))].sort();

  const packageDecision = selectTestPackages({ graph, files, changedPackages });
  const context = { graph, files, changedPackages, packageDecision };
  const suites = {};
  for (const suite of SUITES) {
    suites[suite.name] = full
      ? { run: true, reasons: [full], ...suite.whenFull }
      : suite.select({ ...change, files }, context);
  }

  const scheduled = new Set(full || packageDecision.packages === 'all' ? graph.packages.keys() : packageDecision.packages);
  const weakDependents = graph.weakDependents(changedPackages).filter((name) => !scheduled.has(name));

  return { full, suites, unclassified, weakDependents };
}

function renderSummary(plan) {
  const suites = Object.entries(plan.suites);
  const running = suites.filter(([, decision]) => decision.run).length;
  const lines = ['## CI plan', ''];
  lines.push(plan.full
    ? `**Full run.** ${plan.full}`
    : `**Selective run.** ${running} of ${suites.length} suites run.`);
  lines.push('', '| Suite | Decision | Reasons |', '| --- | --- | --- |');
  for (const [name, decision] of suites) {
    const reasons = decision.reasons.length > 0 ? decision.reasons.join('; ') : 'no relevant changes';
    lines.push(`| ${name} | ${decision.run ? 'run' : 'skip'} | ${reasons.replace(/\|/g, '\\|')} |`);
  }

  const { packages, reactivityOrders } = plan.suites['test-packages'];
  if (packages === 'all') {
    lines.push('', '**Test packages.** all');
  } else if (packages && packages.length > 0) {
    lines.push('', `**Test packages (${packages.length}).** ${packages.map((name) => `\`${name}\``).join(', ')}`);
  }
  const tools = plan.suites['test-tools'];
  if (tools.run && Array.isArray(tools.files)) {
    lines.push('', `**Self-test files (${tools.files.length} of ${tools.totalFiles}).** ${tools.files.map((name) => `\`${name}\``).join(', ')}`);
  }
  if (reactivityOrders && reactivityOrders.length > 0) {
    lines.push('', `**Reactivity orders.** ${reactivityOrders.map((order) => `\`${order}\``).join(', ')}`);
  }

  if (plan.weakDependents.length > 0) {
    const names = plan.weakDependents.map((name) => `\`${name}\``).join(', ');
    lines.push('', `**Weak dependents not planned.** ${names} use a changed package weakly, so the graph skips them. Add \`${FULL_RUN_LABEL}\` if the change can affect them.`);
  }

  if (plan.unclassified.length > 0) {
    lines.push('', `**Unclassified files (${plan.unclassified.length}).** No rule claims these, so the plan is a full run.`, '');
    lines.push(...plan.unclassified.slice(0, 50).map((file) => `- \`${file}\``));
    if (plan.unclassified.length > 50) lines.push(`- and ${plan.unclassified.length - 50} more`);
  }
  return `${lines.join('\n')}\n`;
}

class UsageError extends Error {}

function parseArgs(argv) {
  const options = { labels: [], summary: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new UsageError(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === '--base') options.base = value();
    else if (arg === '--head') options.head = value();
    else if (arg === '--label') options.labels.push(value());
    else if (arg === '--files') options.files = value();
    else if (arg === '--summary') options.summary = true;
    else throw new UsageError(`unknown argument ${arg}`);
  }
  for (const required of ['base', 'head', 'files']) {
    if (!options[required]) throw new UsageError(`--${required} is required`);
  }
  return options;
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\nusage: plan.js --base <ref> --head <ref> [--label <l>]... --files <path>|- [--summary]\n`);
    return 2;
  }

  let graph;
  try {
    graph = loadPackageGraph(REPO_ROOT);
  } catch (error) {
    process.stderr.write(`cannot load the package graph: ${error.message}\n`);
    return 1;
  }

  const input = fs.readFileSync(options.files === '-' ? 0 : options.files, 'utf8');
  const plan = planChange({
    files: input.split(/\r?\n/),
    baseRef: options.base,
    headRef: options.head,
    labels: options.labels,
  }, graph);
  process.stdout.write(options.summary ? renderSummary(plan) : `${JSON.stringify(plan, null, 2)}\n`);
  return 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { planChange, renderSummary, CANARY_TEST_PACKAGE };

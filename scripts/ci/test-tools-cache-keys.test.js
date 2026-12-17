const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const workflow = fs.readFileSync(
  path.join(__dirname, '../../.github/workflows/test-tools.yml'),
  'utf8',
);
const ddpWorkflow = fs.readFileSync(
  path.join(__dirname, '../../.github/workflows/test-ddp-transport.yml'),
  'utf8',
);
const packagesWorkflow = fs.readFileSync(
  path.join(__dirname, '../../.github/workflows/test-packages.yml'),
  'utf8',
);
const windowsWorkflow = fs.readFileSync(
  path.join(__dirname, '../../.github/workflows/windows-selftest.yml'),
  'utf8',
);
const prepareE2eAction = fs.readFileSync(
  path.join(__dirname, '../../.github/actions/prepare-e2e/action.yml'),
  'utf8',
);

function matchingCacheBlocks(cachePath) {
  return workflow
    .split(/(?=^      - name: )/m)
    .filter(block => block.includes(`\n            ${cachePath}\n`));
}

function workflowJobCount() {
  const jobs = workflow.slice(workflow.indexOf('\njobs:\n') + '\njobs:\n'.length);
  return (jobs.match(/^  [a-zA-Z0-9_-]+:\s*$/gm) || []).length;
}

function restoreKeys(block) {
  const lines = block.split('\n');
  const restoreKeysIndex = lines.findIndex(line =>
    /^\s*restore-keys:\s*\|\s*$/.test(line),
  );

  if (restoreKeysIndex === -1) {
    return [];
  }

  const parentIndent = lines[restoreKeysIndex].search(/\S/);
  const keys = [];
  for (const line of lines.slice(restoreKeysIndex + 1)) {
    if (line.trim() === '') {
      continue;
    }
    if (line.search(/\S/) <= parentIndent) {
      break;
    }
    keys.push(line.trim());
  }
  return keys;
}

test('package npm caches use dependency keys without fallback restores', () => {
  const cacheBlocks = matchingCacheBlocks('ci-tools/packages/**/.npm');

  assert.equal(
    cacheBlocks.length,
    workflowJobCount(),
    'expected one package npm cache per job',
  );
  for (const block of cacheBlocks) {
    assert.equal(
      block.match(/^\s*key: (.+)$/m)?.[1],
      "${{ runner.os }}-${{ runner.arch }}-node-26-pkg-npm-${{ hashFiles('ci-tools/packages/**/package.js', 'ci-tools/packages/**/npm-shrinkwrap.json') }}",
    );
    assert.doesNotMatch(block, /^\s*restore-keys:/m);
  }
});

test('dev bundle caches use dependency keys with fallback restores', () => {
  const cacheBlocks = matchingCacheBlocks('ci-tools/.meteor');

  assert.equal(
    cacheBlocks.length,
    workflowJobCount(),
    'expected one dev bundle cache per job',
  );
  for (const block of cacheBlocks) {
    assert.equal(
      block.match(/^\s*key: (.+)$/m)?.[1],
      "${{ runner.os }}-${{ runner.arch }}-node-26-meteor-tools-${{ hashFiles('ci-tools/meteor', 'ci-tools/package-lock.json', 'ci-tools/scripts/generate-dev-bundle.sh', 'ci-tools/scripts/build-dev-bundle-common.sh', 'ci-tools/scripts/dev-bundle-tool-package.js', 'ci-tools/scripts/dev-bundle-server-package.js') }}",
    );
    assert.doesNotMatch(block, /(?:^|['/\s])tools\/package(?:-lock)?\.json/m);
    assert.deepEqual(
      restoreKeys(block),
      [
        '${{ runner.os }}-${{ runner.arch }}-node-26-meteor-tools-',
        '${{ runner.os }}-${{ runner.arch }}-node-26-meteor-',
      ],
    );
  }
});

test('Node 26 workflows do not restore caches created by older Node majors', () => {
  assert.match(
    ddpWorkflow,
    /key: \$\{\{ runner\.os \}\}-node-26-\$\{\{ hashFiles\('\.ci-ddp\/meteor', '\.ci-ddp\/\*\*\/package-lock\.json'\) \}\}/,
  );
  assert.match(ddpWorkflow, /\$\{\{ runner\.os \}\}-node-26-/);
  assert.doesNotMatch(ddpWorkflow, /\$\{\{ runner\.os \}\}-node-24-/);

  assert.match(
    packagesWorkflow,
    /key: \$\{\{ runner\.os \}\}-node-26-meteor-\$\{\{ hashFiles\('\.ci-packages\/meteor', '\.ci-packages\/\*\*\/package-lock\.json'\) \}\}/,
  );
  assert.match(packagesWorkflow, /\$\{\{ runner\.os \}\}-node-26-meteor-/);
  assert.doesNotMatch(packagesWorkflow, /\$\{\{ runner\.os \}\}-node-24-meteor-/);

  const windowsCacheBlock = windowsWorkflow
    .split(/(?=^      - name: )/m)
    .find(block => block.includes('\n            dev_bundle/\n'));

  assert.ok(windowsCacheBlock, 'expected the Windows dependency cache');
  assert.match(
    windowsCacheBlock,
    /key: \$\{\{ runner\.os \}\}-node-26-meteor-\$\{\{ hashFiles\('meteor', 'meteor\.bat'\) \}\}/,
  );
  assert.deepEqual(
    restoreKeys(windowsCacheBlock),
    ['${{ runner.os }}-node-26-meteor-'],
  );
});

test('Windows preparation retries transient get-ready failures', () => {
  assert.match(windowsWorkflow, /\$maxAttempts = 3/);
  assert.match(
    windowsWorkflow,
    /for \(\$attempt = 1; \$attempt -le \$maxAttempts; \$attempt\+\+\)/,
  );
  assert.match(windowsWorkflow, /if \(\$LASTEXITCODE -eq 0\)/);
  assert.match(
    windowsWorkflow,
    /if \(\$attempt -eq \$maxAttempts\) \{\s*throw /,
  );
});

test('Test Tools and prepare-e2e hash dev_bundle inputs and ensure fresh dev_bundle on cache miss', () => {
  const devBundleInputs = [
    'scripts/generate-dev-bundle.sh',
    'scripts/build-dev-bundle-common.sh',
    'scripts/dev-bundle-tool-package.js',
    'scripts/dev-bundle-server-package.js',
  ];

  for (const input of devBundleInputs) {
    assert.match(workflow, new RegExp(input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(prepareE2eAction, new RegExp(input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }

  const ensureMatches = workflow.match(/bash \.\/scripts\/ci\/ensure-dev-bundle\.sh/g) || [];
  assert.equal(ensureMatches.length, workflowJobCount(), 'expected one ensure-dev-bundle guard per job');
  assert.match(prepareE2eAction, /bash \.\/scripts\/ci\/ensure-dev-bundle\.sh/);
});

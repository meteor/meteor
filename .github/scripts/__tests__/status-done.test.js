// Tests for status-done.js using Node's built-in test runner (node:test)

const { test } = require('node:test');
const assert = require('node:assert');
const markDone = require('../status-done.js');

const issue = (labels, extra = {}) => ({ state: 'open', labels: labels.map((name) => ({ name })), ...extra });
const linked = (number, nameWithOwner = 'meteor/meteor') => ({ number, repository: { nameWithOwner } });
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

// Records the label writes. `issues` maps the numbers that exist to what the REST API
// returns for them; `linkedIssues` is what the GraphQL query returns (links made by hand).
function githubMock({ issues = {}, linkedIssues = [] } = {}) {
  const calls = [];
  return {
    calls,
    graphql: async () => ({ repository: { pullRequest: { closingIssuesReferences: { nodes: linkedIssues } } } }),
    rest: {
      issues: {
        get: async ({ issue_number }) => {
          if (issues[issue_number] === 'deleted') throw httpError(410);
          if (!issues[issue_number]) throw httpError(404);
          return { data: issues[issue_number] };
        },
        addLabels: async ({ issue_number, labels }) => calls.push(['add', issue_number, ...labels]),
        removeLabel: async ({ issue_number, name }) => calls.push(['remove', issue_number, name]),
      },
    },
  };
}

const context = (action, body = null) => ({
  repo: { owner: 'meteor', repo: 'meteor' },
  payload: { action, pull_request: { number: 15100, body } },
});

test('marks the open issues a merged pull request closes as done', async () => {
  const github = githubMock({
    issues: {
      1: issue(['type: bug', 'status: in-progress']),
      // A stale issue loses `status: stale` too: it only sits next to another status.
      2: issue(['status: confirmed', 'status: stale']),
      3: issue(['status: done']),
      4: issue(['status: in-progress'], { state: 'closed' }),
      5: issue(['status: in-progress'], { pull_request: {} }),
      6: 'deleted',
      // Each of these would be marked if a reference the keyword does not reach counted.
      7: issue(['status: in-progress']),
      8: issue(['status: in-progress']),
      9: issue(['status: in-progress']),
      10: issue(['status: in-progress']),
    },
  });
  const body = [
    'Fixes #1, #7',
    'closes: Meteor/Meteor#2',
    'RESOLVES https://github.com/meteor/meteor/issues/3',
    'Fixed #4, fixes #5, fixes #6 and fixes #11 (a typo)',
    'Fixes meteor/blaze#8, fixes https://github.com/meteor/blaze/issues/9',
    'See #10, prefixes #10, fixes#10, fixes #10a, <!-- fixes #10 -->',
    'Fixes',
    '#10',
  ].join('\n');
  await markDone({ github, context: context('closed', body) });
  assert.deepStrictEqual(github.calls, [
    ['remove', 1, 'status: in-progress'],
    ['add', 1, 'status: done'],
    ['remove', 2, 'status: confirmed'],
    ['remove', 2, 'status: stale'],
    ['add', 2, 'status: done'],
  ]);
});

const markdownCases = [
  ['ignores an HTML comment that continues to the end of the body', [
    '<!-- Triage example: Fixes #3 --> Fixes #1',
    '',
    '<!-- Template reminder',
    'Fixes #2',
  ], [1]],
  ['ignores an HTML comment that spans multiple Markdown nodes', [
    'Fixes #1',
    '',
    '<div>',
    '<!-- Template example',
    '',
    'Fixes #2',
    '-->',
    '</div>',
    '',
    'Fixes #3',
  ], [1, 3]],
  ['keeps the reference between literal comment markers', [
    '`<!--`',
    '',
    'Fixes #1',
    '',
    '`-->`',
  ], [1]],
  ['ignores closing references in Markdown code examples', [
    'Fixes #1',
    '',
    'Example: `Fixes #2`',
    '',
    '```text',
    'Fixes #3',
    '```',
    '',
    '    Fixes #4',
  ], [1]],
];

for (const [name, lines, expectedIssues] of markdownCases) {
  test(name, async () => {
    const github = githubMock({ issues: { 1: issue([]), 2: issue([]), 3: issue([]), 4: issue([]) } });

    await markDone({ github, context: context('closed', lines.join('\n')) });

    assert.deepStrictEqual(github.calls, expectedIssues.map((number) => ['add', number, 'status: done']));
  });
}

test('marks the issues linked by hand once, from this repository only', async () => {
  const github = githubMock({
    issues: { 1: issue(['status: ready']), 2: issue(['status: confirmed']), 3: issue(['status: ready']) },
    linkedIssues: [linked(2), linked(3, 'meteor/blaze'), linked(1)],
  });
  await markDone({ github, context: context('closed', 'Fixes #2') });
  assert.deepStrictEqual(github.calls, [
    ['remove', 2, 'status: confirmed'],
    ['add', 2, 'status: done'],
    ['remove', 1, 'status: ready'],
    ['add', 1, 'status: done'],
  ]);
});

test('goes on when a label or an issue goes away during the run', async () => {
  const github = githubMock({
    issues: { 1: issue(['status: in-progress']), 2: issue(['status: confirmed']), 3: issue(['status: ready']) },
  });
  const { removeLabel, addLabels } = github.rest.issues;
  github.rest.issues.removeLabel = async (params) => {
    if (params.issue_number === 1) throw httpError(404);
    return removeLabel(params);
  };
  github.rest.issues.addLabels = async (params) => {
    if (params.issue_number === 2) throw httpError(410);
    return addLabels(params);
  };
  await markDone({ github, context: context('closed', 'Fixes #1\nFixes #2\nFixes #3') });
  assert.deepStrictEqual(github.calls, [
    ['add', 1, 'status: done'],
    ['remove', 2, 'status: confirmed'],
    ['remove', 3, 'status: ready'],
    ['add', 3, 'status: done'],
  ]);
});

test('removes status: done from a pull request that gets new commits', async () => {
  const github = githubMock();
  await markDone({ github, context: context('synchronize') });
  assert.deepStrictEqual(github.calls, [['remove', 15100, 'status: done']]);
});

test('ignores a status: done already gone from the pull request', async () => {
  const github = githubMock();
  github.rest.issues.removeLabel = async () => {
    throw httpError(404);
  };
  await markDone({ github, context: context('synchronize') });
});

test('still fails on any other error', async () => {
  const github = githubMock({ issues: { 1: issue(['status: confirmed']) } });
  github.rest.issues.removeLabel = async () => {
    throw httpError(500);
  };
  await assert.rejects(markDone({ github, context: context('synchronize') }), { status: 500 });
  await assert.rejects(markDone({ github, context: context('closed', 'Fixes #1') }), { status: 500 });
  github.rest.issues.get = async () => {
    throw httpError(500);
  };
  await assert.rejects(markDone({ github, context: context('closed', 'Fixes #1') }), { status: 500 });
});

// Tests for status-done.js using Node's built-in test runner (node:test)

const { test } = require('node:test');
const assert = require('node:assert');
const markDone = require('../status-done.js');

const issue = (number, labels, extra = {}) => ({
  number,
  state: 'OPEN',
  repository: { nameWithOwner: 'meteor/meteor' },
  labels: { nodes: labels.map((name) => ({ name })) },
  ...extra,
});

// Records the label writes; `closingIssues` is what the GraphQL query returns.
function githubMock(closingIssues = []) {
  const calls = [];
  return {
    calls,
    graphql: async () => ({ repository: { pullRequest: { closingIssuesReferences: { nodes: closingIssues } } } }),
    rest: {
      issues: {
        addLabels: async ({ issue_number, labels }) => calls.push(['add', issue_number, ...labels]),
        removeLabel: async ({ issue_number, name }) => calls.push(['remove', issue_number, name]),
      },
    },
  };
}

const context = (action) => ({
  repo: { owner: 'meteor', repo: 'meteor' },
  payload: { action, pull_request: { number: 15100 } },
});

test('marks the open issues a merged pull request closes as done', async () => {
  const github = githubMock([
    issue(1, ['type: bug', 'status: in-progress']),
    // A stale issue loses `status: stale` too: it only sits next to another status.
    issue(2, ['status: confirmed', 'status: stale']),
    issue(3, ['status: done']),
    issue(4, ['status: in-progress'], { state: 'CLOSED' }),
    issue(5, ['status: in-progress'], { repository: { nameWithOwner: 'meteor/blaze' } }),
  ]);
  await markDone({ github, context: context('closed') });
  assert.deepStrictEqual(github.calls, [
    ['remove', 1, 'status: in-progress'],
    ['add', 1, 'status: done'],
    ['remove', 2, 'status: confirmed'],
    ['remove', 2, 'status: stale'],
    ['add', 2, 'status: done'],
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
    throw Object.assign(new Error('Label does not exist'), { status: 404 });
  };
  await markDone({ github, context: context('synchronize') });
});

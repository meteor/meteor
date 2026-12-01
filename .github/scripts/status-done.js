/**
 * Keeps `status: done` true (LABELS.md), run by the Status Done workflow.
 *
 * - A pull request merged into a release branch: GitHub closes the issues it fixes only
 *   once that branch reaches the default branch, so each open issue it closes gets
 *   `status: done` in place of its other `status:` labels.
 * - New commits on a pull request marked `status: done`: the approval it stood for does
 *   not cover them, so the label goes.
 */
const DONE = 'status: done';

const CLOSING_ISSUES = `
  query ($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        closingIssuesReferences(first: 50) {
          nodes {
            number
            state
            repository { nameWithOwner }
            labels(first: 100) { nodes { name } }
          }
        }
      }
    }
  }`;

module.exports = async ({ github, context }) => {
  const { owner, repo } = context.repo;
  const pullRequest = context.payload.pull_request;

  if (context.payload.action === 'synchronize') {
    // Someone may have removed it since the push: nothing left to do then.
    await github.rest.issues
      .removeLabel({ owner, repo, issue_number: pullRequest.number, name: DONE })
      .catch((error) => {
        if (error.status !== 404) throw error;
      });
    return;
  }

  const { repository } = await github.graphql(CLOSING_ISSUES, { owner, repo, number: pullRequest.number });
  for (const issue of repository.pullRequest.closingIssuesReferences.nodes) {
    // A pull request can close issues in other repositories.
    if (issue.state !== 'OPEN' || issue.repository.nameWithOwner !== `${owner}/${repo}`) continue;
    const labels = issue.labels.nodes.map((label) => label.name);
    for (const name of labels.filter((label) => label.startsWith('status: ') && label !== DONE)) {
      await github.rest.issues.removeLabel({ owner, repo, issue_number: issue.number, name });
    }
    if (!labels.includes(DONE)) {
      await github.rest.issues.addLabels({ owner, repo, issue_number: issue.number, labels: [DONE] });
    }
  }
};

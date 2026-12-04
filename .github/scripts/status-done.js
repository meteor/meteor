/**
 * Keeps `status: done` true (LABELS.md), run by the Status Done workflow.
 *
 * - A pull request merged into a release branch: GitHub closes the issues it fixes only
 *   once that branch reaches the default branch, so each open issue it closes gets
 *   `status: done` in place of its other `status:` labels. GitHub links closing keywords
 *   only on pull requests to the default branch, so they are read from the description,
 *   next to the issues linked by hand.
 * - New commits on a pull request marked `status: done`: the approval it stood for does
 *   not cover them, so the label goes.
 */
const DONE = 'status: done';

// GitHub's closing keywords, one per issue: `Fixes #10`, `Closes: owner/repo#10`, or an issue URL.
const CLOSING_REFERENCE =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?[ \t]+(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/|([\w.-]+\/[\w.-]+)?#)(\d+)\b/gi;

const LINKED_ISSUES = `
  query ($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        closingIssuesReferences(first: 50) {
          nodes {
            number
            repository { nameWithOwner }
          }
        }
      }
    }
  }`;

// Someone may have removed the label, or the issue (410 once deleted), in the meantime: nothing left to do then.
const ignoreMissing = (error) => {
  if (error.status !== 404 && error.status !== 410) throw error;
};

module.exports = async ({ github, context }) => {
  const { owner, repo } = context.repo;
  const pullRequest = context.payload.pull_request;
  const removeLabel = (issue_number, name) =>
    github.rest.issues.removeLabel({ owner, repo, issue_number, name }).catch(ignoreMissing);

  if (context.payload.action === 'synchronize') {
    await removeLabel(pullRequest.number, DONE);
    return;
  }

  // A pull request can close issues in other repositories.
  const thisRepository = `${owner}/${repo}`;
  const issueNumbers = new Set();
  const { repository } = await github.graphql(LINKED_ISSUES, { owner, repo, number: pullRequest.number });
  for (const issue of repository.pullRequest.closingIssuesReferences.nodes) {
    if (issue.repository.nameWithOwner === thisRepository) issueNumbers.add(issue.number);
  }
  // Text hidden in an HTML comment, which the reviewer does not see, does not count.
  const description = (pullRequest.body ?? '').replace(/<!--[\s\S]*?-->/g, '');
  for (const [, urlRepository, shortRepository, number] of description.matchAll(CLOSING_REFERENCE)) {
    if ((urlRepository ?? shortRepository ?? thisRepository).toLowerCase() === thisRepository.toLowerCase()) {
      issueNumbers.add(Number(number));
    }
  }

  for (const issue_number of issueNumbers) {
    const response = await github.rest.issues.get({ owner, repo, issue_number }).catch(ignoreMissing);
    // `#N` can be a pull request too.
    if (!response || response.data.pull_request || response.data.state !== 'open') continue;
    const labels = response.data.labels.map((label) => label.name);
    for (const name of labels.filter((label) => label.startsWith('status: ') && label !== DONE)) {
      await removeLabel(issue_number, name);
    }
    if (!labels.includes(DONE)) {
      await github.rest.issues.addLabels({ owner, repo, issue_number, labels: [DONE] }).catch(ignoreMissing);
    }
  }
};

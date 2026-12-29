---
name: leaving-comments
description: Use whenever posting anything to GitHub on the user's behalf — opening or editing a PR or issue, PR or issue comments, inline review comments, review bodies, and replies to bots or reviewers. Covers AI disclosure, human review, templates and test evidence.
---

# Leaving Comments

Disclose when an agent writes a post on a contributor's behalf. Attribute only the text the agent wrote. A disclosure on a PR description says nothing about who implemented or tested the change.

## Attribution Line

Start every post with the opener for its kind from the table below, as a quote line, then a blank line, then the post. A comment looks like this:

```md
> 🤖 Comment by an AI agent on behalf of @LOGIN.

Actual comment starts here.
```

| Where | Opener |
|-------|--------|
| New PR or issue body | `> 🤖 Opened by an AI agent on behalf of @LOGIN.` |
| Comments, replies, inline review comments, review bodies | `> 🤖 Comment by an AI agent on behalf of @LOGIN.` |
| Substantive edit to a PR or issue body | `> 🤖 Updated by an AI agent on behalf of @LOGIN.`, replacing any earlier `Updated by` line. It goes right after the `Opened by` line when there is one (kept unchanged), otherwise first |

- Name the model only if the contributor opts in. Replace `an AI agent` with the public model name verified by the harness. If unavailable, keep the generic wording.
- For a reply, append `Reviewed by @LOGIN before posting.` to the quote line only if that person reviewed the final wording. If the agent posts directly without human review, append `Posted without human review.` If review status is unknown, omit the claim. Permission to post alone does not establish review.
- `LOGIN`: output of `gh api user --jq .login`. Never the repository owner or a copied example.
- Editing someone else's PR keeps their opener, model and login: read it first with `gh pr view <n> --json body,author`.
- Put attribution in the body and leave it out of the PR title.
- One attribution per post, on its own quote line; the only exception is the opener plus one `Updated by` line after an edit. No horizontal rule, heading, or signature footer.
- Skip it only for commit messages and text the user explicitly asked to post verbatim without attribution.

## PR and Issue Templates

A new PR or issue body answers every item of the repository template. `gh pr create --body-file` and `gh issue create --body-file` skip the template, so read it first:

- PR: `.github/PULL_REQUEST_TEMPLATE.md`. The body after the opener has these sections:
  - `## Summary`: what the change accomplishes and why, the big picture first.
  - `## Related`: the issue it fixes (`Fixes #123`) or the Discussions thread for a feature. Work over an hour needs a prior issue or discussion; when there is none, tell the user before opening.
  - `## Tests`: use the [testing skill](../testing/SKILL.md#describe-and-verify-regressions) before opening the PR. Summarize which behavior the checks exercised, what ran, the result and any gaps. Explain why if no test was added.
    - For a fix, check that the test triggers the reported failure (e.g. a rebuild after an edit). Say whether the same test failed before the fix and passed afterward. Flag an unverified baseline explicitly.
    - For a feature, flag relevant untested edge cases and ask the contributor about unclear compatibility expectations.
- For issues, check [issue routing](../../ISSUE_TEMPLATE/config.yml). Blank issues are disabled.
  - Send feature requests to [Meteor Discussions](https://github.com/meteor/meteor/discussions) and help questions to the [forums](https://forums.meteor.com/).
  - For a bug, use the [bug template](../../ISSUE_TEMPLATE/ISSUE_TEMPLATE.md). Use a descriptive title. Give each checklist item its own heading covering the Meteor version, last working version if applicable, OS, expected and actual behavior, and a reproduction repository with steps. Route Blaze bugs to [meteor/blaze](https://github.com/meteor/blaze).
  - For a non-bug investigation tracked in an issue, state the question, findings, evidence and related links.

Template HTML comments are guidance, not body content: answer them and leave the comment out. Ask the user for any answer you cannot verify, such as a version, OS, or reproduction repository; an unanswered item is a reason to ask, never to invent. Before posting, check that every template item has an answer.

## Style

- Lead with the conclusion.
- Cite the relevant code, behavior, check, or reproduction.
- Keep it concise: no filler, canned thanks, or status narration.
- Distinguish verified facts from judgment.

## Before and After Posting

1. Check the whole post, including quoted text and attachments, for secrets and private details.
2. Use `--body-file` for multiline posts (with `gh api`, such as for inline review comments, use `-F body=@<file>`) so quoting and blank lines render as written.
3. Verify GitHub returned the comment, review, PR, or issue URL.
4. Resolve a review thread only after its reply posted successfully.

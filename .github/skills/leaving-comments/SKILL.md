---
name: leaving-comments
description: Use whenever posting anything to GitHub on the user's behalf — opening or editing a PR or issue, PR or issue comments, inline review comments, review bodies, and replies to bots or reviewers. Defines the required AI attribution line naming the model, the PR and issue template answers, and the comment style.
---

# Leaving Comments

Every agent-authored post on GitHub tells maintainers that an AI wrote it and which model, so they can watch for that model's quirks.

## Attribution Line

Start every post with the opener for its kind from the table below, as a quote line, then a blank line, then the post. A comment looks like this:

```md
> 🤖 Comment by <model> on behalf of @LOGIN.

Actual comment starts here.
```

| Where | Opener |
|-------|--------|
| New PR or issue body | `> 🤖 Opened by <model> on behalf of @LOGIN.` |
| Comments, replies, inline review comments, review bodies | `> 🤖 Comment by <model> on behalf of @LOGIN.` |
| Substantive edit to a PR or issue body | `> 🤖 Updated by <model> on behalf of @LOGIN.`, replacing any earlier `Updated by` line. It goes right after the `Opened by` line when there is one (kept unchanged), otherwise first |

- `<model>`: the verified public name of the model writing the post, as the harness reports it (e.g. `Claude Opus 5.5`). If the harness does not expose a model name, use the harness name. Never guess.
- `LOGIN`: output of `gh api user --jq .login`. Never the repository owner or a copied example.
- Editing someone else's PR keeps their opener, model and login: read it first with `gh pr view <n> --json body,author`.
- A PR title is not a post; the attribution goes in the body.
- One attribution per post, on its own quote line; the only exception is the opener plus one `Updated by` line after an edit. No horizontal rule, heading, or signature footer.
- Skip it only for commit messages and text the user explicitly asked to post verbatim without attribution.

## PR and Issue Templates

A new PR or issue body answers every item of the repository template. `gh pr create --body-file` and `gh issue create --body-file` skip the template, so read it first:

- PR: `.github/PULL_REQUEST_TEMPLATE.md`. The body after the opener has these sections:
  - `## Summary`: what the change accomplishes and why, the big picture first.
  - `## Related`: the issue it fixes (`Fixes #123`) or the Discussions thread for a feature. Work over an hour needs a prior issue or discussion; when there is none, tell the user before opening.
  - `## Tests`: the tests added for the new behavior or bug fix and the commands run. When no test was added, say why.
- Issue: `.github/ISSUE_TEMPLATE/`. Use the format that fits the post: the bug template, or one of the other formats `config.yml` lists, such as a feature request or a shared investigation. Blaze bugs go to `meteor/blaze`.
  - A bug report answers each checklist item under its own heading: Meteor version, last working Meteor version (or "unknown"), operating system, expected behavior, actual behavior, and a reproduction (repository URL and steps).
  - Any other issue states what it proposes or found, the evidence behind it, and links to related issues or discussions.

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

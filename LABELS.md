## Labels

Labels are defined in [`.github/labels.yml`](.github/labels.yml) and applied to the repository by the [Labels workflow](.github/workflows/labels.yml). To add, rename or remove a label, open a pull request on that file: a label created in the repository settings and missing from the manifest is deleted by the next run. A rename takes a `from_name` line with the current name, to remove in a later pull request: while it is there, the workflow leaves that label's color and description alone.

Every label belongs to one facet, written as a prefix, apart from the few standalone labels listed at the end, so the label picker groups them and searches read well: `is:open label:"area: ddp" label:"status: needs-triage"`.

### An example: from a bug report to its release

How the labels work together, on a bug in the installer.

1. **Report.** The bug report template sets `type: bug` and `status: needs-triage`.
2. **Triage.** A triager adds `area: cli`, the area of the installer, and replaces `status: needs-triage` with `status: confirmed` once the bug is reproduced.
3. **Fix.** On the pull request, GitHub Actions adds `area: cli` from the files changed ([path rules](.github/labeler.yml)), and CodeRabbit suggests `type: bug` for a maintainer to apply ([its instructions](.coderabbit.yaml)).
4. **Priority.** If the bug blocks production deployments, a maintainer of the area flags it, and the Meteor Software team sets `priority: critical`.
5. **Release.** Once the fix is planned for a patch release, the issue gets that release's [milestone](https://github.com/meteor/meteor/milestones). To see what a release targets in one area, open its milestone and filter by the label, `area: cli` here. Once the fix merges into the release branch, the issue gets `status: done`. The label leaves it open: check it at release time, with the query below.

### `type:` what the item is

One per item.

- `type: bug`: something does not work as documented or as it used to. Preset by the bug report template.
- `type: feature`: new behavior or capability.
- `type: docs`: documentation is missing, wrong or unclear.
- `type: maintenance`: repository chores (CI, tooling, dependencies, refactors without behavior change). An area applies only when the change sits in one, a dependency bump in a package for instance; CI and repository tooling have none.
- `type: security`: security hardening. Report vulnerabilities privately, see [SECURITY.md](SECURITY.md).

### `area:` which part of Meteor

One or more per item. Pull requests get them automatically from the paths they change ([`.github/labeler.yml`](.github/labeler.yml)); on issues, a triager adds them (a best guess is fine).

| Area | Covers |
|---|---|
| `area: accounts` | accounts-*, password, passwordless, 2FA, OAuth and login services, roles |
| `area: blaze` | Blaze integration in this repository (Blaze itself lives in [meteor/blaze](https://github.com/meteor/blaze)) |
| `area: build` | Isobuild, compilers, minifiers, modules, HMR, CSS, Babel and SWC |
| `area: cli` | the `meteor` command: tool, shell, installer, version solver, self-tests |
| `area: core` | runtime packages: meteor, core-runtime, EJSON, check, random |
| `area: create` | `meteor create`, skeletons and example apps |
| `area: ddp` | DDP client and server, transports, methods and subscriptions |
| `area: docs` | pull requests that change the docs or the guide and nothing else |
| `area: instrumentation` | instrumentation, logging and OpenTelemetry, while this roadmap front is active (then `area: core`) |
| `area: livequery` | oplog, change streams and the observe drivers |
| `area: minimongo` | Minimongo: client collections, selectors, modifiers, observe |
| `area: mobile` | Cordova, Capacitor, iOS and Android builds |
| `area: mongo` | Mongo collections and driver, allow/deny, npm-mongo |
| `area: offline` | the offline package and the PWA skeleton, while this roadmap front is active (then `area: webapp`) |
| `area: packages` | other core packages: email, fetch, url, deprecated and imported packages |
| `area: reactivity` | Tracker, reactive-var, reactive-dict, session |
| `area: release` | release process, packaging and version bumps |
| `area: rspack` | the Rspack bundler integration (the modern build stack) |
| `area: testing` | the test harness: tinytest, test-in-*, e2e (not the self-tests that come with a CLI change) |
| `area: types` | TypeScript declarations and type tests |
| `area: webapp` | webapp, boilerplate, browser policy, autoupdate, server rendering |

`platform: windows` marks items specific to Windows. It combines with any area. On a pull request it also adds Windows Selftest to the [CI Plan](.github/workflows/ci-plan.yml), which otherwise plans Windows only for a full run or a change to `scripts/windows/`, the Windows workflow, or a `.ps1`, `.bat` or `.cmd` file. Add it when a change can behave differently on Windows, such as path handling, symlinks, shell commands or child processes. Adding or removing it plans again without a push.

### `status:` where the item stands

One per open issue, plus `status: stale` next to it when the issue goes quiet. Pull requests use GitHub's own states (draft, review, merged) instead, apart from `status: done`.

- `status: needs-triage`: new, nobody looked at it yet. Preset by the bug report template.
- `status: needs-reproduction`: a minimal reproduction is needed before anyone can work on it.
- `status: needs-info`: waiting for information from the author.
- `status: confirmed`: reproduced or accepted; the cause or the design is still open.
- `status: in-discussion`: the approach is still being discussed.
- `status: ready`: clear and accepted, nobody on it yet. Pick it up.
- `status: in-progress`: someone is working on it.
- `status: blocked`: waiting on something else (a release, another pull request, a decision).
- `status: done`: on an issue, its fix is merged into a release branch, and the issue waits for the release; the label leaves it open. On a pull request, approved with every check passed and held on purpose.
- `status: stale`: no human comment for 90 days. The weekly [inactive issues script](.github/scripts/inactive-issues.js) adds it next to the status the issue already has, and removes it on its next run after a human comments or once the issue is `status: in-progress` or `status: done`, so the issue is back where it stood. It never closes anything.

GitHub closes issues only from `devel`, and it ignores closing keywords on a pull request to any other branch. A fix merged into a release branch therefore leaves its issue open until the release, and after it unless a commit message carries the keyword. The [Status Done workflow](.github/workflows/status-done.yml) sets `status: done` on the issues a pull request closes when it merges into a `release-*` branch: the ones its description lists with a closing keyword (`Fixes #N`), an integration pull request included, and the ones linked to it by hand. It removes the label from a pull request that gets new commits, not from its issues. On a held pull request, a maintainer sets it by hand, on the pull request only: its issue gets it from the workflow once the fix merges, so a new commit on the pull request never leaves the issue hidden.

The usual path: `needs-triage` → `needs-reproduction`, `needs-info` or `confirmed` (or closed with GitHub's "duplicate" or "not planned" reason) → `in-discussion` when the fix is not obvious, `ready` when it is → `in-progress` → `done`.

Issues waiting for triage: [`is:issue is:open label:"status: needs-triage"`](https://github.com/meteor/meteor/issues?q=is%3Aissue+is%3Aopen+label%3A%22status%3A+needs-triage%22).

What is left in a release, here 3.6.2: [`is:open milestone:"Release 3.6.2" -label:"status: done"`](https://github.com/meteor/meteor/issues?q=is%3Aopen+milestone%3A%22Release+3.6.2%22+-label%3A%22status%3A+done%22). Once it ships, the issues still to close: [`is:issue is:open milestone:"Release 3.6.2" label:"status: done"`](https://github.com/meteor/meteor/issues?q=is%3Aissue+is%3Aopen+milestone%3A%22Release+3.6.2%22+label%3A%22status%3A+done%22).

### `legacy:` issues from before 3.0

For issues reported before 3.0 shipped (on 0.x, 1.x, 2.x or a 3.0 beta or release candidate) that may not apply to 3.x. They combine with any status.

- `legacy: needs-review`: may only affect releases before 3.0, someone needs to check it on 3.x. The [Labels workflow](.github/workflows/labels.yml) adds it to the open issues opened before July 15, 2024, feature requests aside, and never adds it back once removed; triagers add it to later issues reported on an older release. If it still reproduces on 3.x, remove the label and keep going with the usual flow.
- `legacy: pre-3 only`: confirmed to affect only releases before 3.0. Replace `legacy: needs-review` with it and close the issue as "not planned", with a short comment on what was checked and the fix or alternative on 3.x.

Issues to check: [`is:issue is:open label:"legacy: needs-review"`](https://github.com/meteor/meteor/issues?q=is%3Aissue+is%3Aopen+label%3A%22legacy%3A+needs-review%22).

### `priority:` the roadmap

Set by the Meteor Software team, since it reflects their planning.

- `priority: critical`: breaks production apps or every user; may justify a backport.
- `priority: next`: planned for the next releases.
- `priority: candidate`: considered for the roadmap, not committed yet.
- `priority: low`: valid, but not soon.

### `ci:` how much CI runs

- `ci: full`: plans every CI suite on a pull request, with all test packages and both reactivity orders, instead of only what the changes affect ([CI Plan](.github/workflows/ci-plan.yml)). Add it when a change can break code the package graph does not see, such as a weak dependency or an environment variable another package reads. Adding or removing it plans again without a push. A pull request from a `release-X.Y` or `release-X.Y.Z` branch into `devel` plans a full run without it. Other `release-*` branches, such as `release-bump-deps`, need the label.

### Standalone labels

- `experimental`: exploration or proof of concept, with no commitment to adopt it. It combines with any type, status or priority: a proof of concept inside planned work is `priority: next` + `experimental`, a pure exploration has no priority at all.
- `good first issue`: a good first contribution for someone new to the codebase.
- `help wanted`: accepted and open to community contributions.
- `hacktoberfest-accepted`: accepted for [Hacktoberfest](https://hacktoberfest.com/).
- `dependencies`: pull requests that update a dependency (Dependabot).

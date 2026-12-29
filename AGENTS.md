# Meteor

Full-stack JavaScript platform for modern web and mobile applications.

## Commands

```bash
./meteor run                                 # Run from source
./meteor create my-app                       # Create app
./meteor self-test                           # CLI tests
./meteor test-packages ./packages/<name>     # Package tests (browser UI at localhost:3000)
./packages/test-in-console/run.sh "<name>"   # Package tests (terminal output via Puppeteer)
npm run test:unit                            # Unit tests (Jest)
npm run test:e2e                             # E2E tests (Jest + Playwright)
npm run test:e2e:groups                      # List E2E groups
npm run test:e2e:group -- monorepo            # Run the same E2E group as CI
npm run test:native -- --platform=android    # Native mobile smoke tests (Maestro)
```

> **Note:** `./meteor test-packages` starts a web server and waits for a browser —
> it produces no terminal output. For automated/headless runs, use
> `./packages/test-in-console/run.sh "<package>"` instead, which runs the same tests
> via Puppeteer and prints pass/fail results to stdout.

## Structure

```
packages/          # Core Meteor packages (~100+)
tools/             # CLI & build system (Isobuild)
npm-packages/      # Published @meteorjs/* packages
scripts/           # Build & release automation
```

## Key Entry Points

| Task | Location |
|------|----------|
| CLI commands | `tools/cli/commands.js` |
| Build system | `tools/isobuild/bundler.js` |
| Package lookup | `packages/<name>/package.js` |
| Modern bundler | `packages/rspack/`, `packages/tools-core/` |

## Pull Requests and CI

CI Plan (`scripts/ci/plan.js`) picks the suites a pull request needs from its changed files and the package graph.

- Preview it: `git -c core.quotePath=false diff --no-renames --name-only origin/devel... | node scripts/ci/plan.js --base devel --head "$(git branch --show-current)" --files - --summary`
- Add the `ci: full` label when the change can break code the package graph does not see (a weak dependency, an environment variable another package reads), or when asked for a full run. The plan summary lists weak dependents it skipped.
- Add the `platform: windows` label when the change can behave differently on Windows (path handling, symlinks, shell commands, child processes). Without it, Windows Selftest is planned only for full runs and for changes to `scripts/windows/`, its workflow, or a `.ps1`, `.bat` or `.cmd` file.
- Name release branches `release-X.Y` or `release-X.Y.Z`. A pull request from one into `devel` plans a full run. Other names, such as `release-3.7-fix`, do not.
- A new path must belong to a suite in `scripts/ci/plan.js`, or to `FILES_OUTSIDE_SUITES`. Unclaimed files plan a full run.
- To run every test and check workflow on a branch, dispatch Release CI: `gh workflow run release-ci.yml --ref <branch>`. It does not build the docs.

## Skills

Load these for detailed context on specific topics:

| Skill | When to use |
|-------|-------------|
| [codebase](.github/skills/codebase/SKILL.md) | Build system, CLI, isobuild, tools/ directory |
| [conventions](.github/skills/conventions/SKILL.md) | Writing packages, CLI commands, code patterns |
| [testing](.github/skills/testing/SKILL.md) | Test value, planning and refinement, change scope, test layers, and focused verification |
| [self-testing](.github/skills/self-testing/SKILL.md) | CLI contracts, sandboxed tool state, process assertions, and focused self-test execution |
| [package-testing](.github/skills/package-testing/SKILL.md) | Package runtime contracts, Tinytest, client/server placement, and asynchronous test execution |
| [e2e-testing](.github/skills/e2e-testing/SKILL.md) | E2E design, fixtures, assertions, isolation, CI groups, and coverage-report maintenance |
| [ci-runners](.github/skills/ci-runners/SKILL.md) | Creating GitHub Actions jobs, choosing Meteor runners and containers, and cleaning up job files |
| [packages](.github/skills/packages/SKILL.md) | Finding packages by feature, understanding dependencies |
| [modern-tools](.github/skills/modern-tools/SKILL.md) | tools-core utilities, rspack, modern integrations |
| [sync-modern-tool-versions](.github/skills/sync-modern-tool-versions/SKILL.md) | Synchronizing modern-tool npm packages, dependency floors, constants, templates, and fixtures |
| [ai-context](.github/skills/ai-context/SKILL.md) | Creating, updating, or maintaining AI documentation files |
| [changelog](.github/skills/changelog/SKILL.md) | Writing, reviewing, or editing changelog entries for releases |
| [release-roadmap](.github/skills/release-roadmap/SKILL.md) | Updating roadmap priorities and the README release table when planning or shipping a release |
| [version-bump](.github/skills/version-bump/SKILL.md) | Bumping package versions for beta, RC, and official releases |
| [docs-gap](.github/skills/docs-gap/SKILL.md) | Analyzing release changes for missing user-facing documentation |

## Package Domains

| Category | Packages |
|----------|----------|
| Auth | `accounts-base`, `accounts-password`, `accounts-oauth` |
| Database | `mongo`, `minimongo`, `ddp-server`, `ddp-client` |
| Build | `babel-compiler`, `ecmascript`, `typescript`, `rspack` |
| Web | `webapp`, `autoupdate`, `reload` |
| Reactivity | `tracker`, `reactive-var`, `reactive-dict` |

## Runtime

- Bundled runtime (`devel` / Meteor 3.6): **Node.js 26.15.0** and **npm 11.20.0** — check `scripts/build-dev-bundle-common.sh` (`NODE_VERSION`, `NPM_VERSION`)
- Documented host minimum for `npm install -g meteor`: **Node.js 24+** — check `v3-docs/docs/about/install.md`
- Package/runtime floors: `engines.node` (`>=20.x`) in `npm-packages/meteor-installer/package.json` and `MIN_NODE_VERSION` (`v18.16.0`) in `tools/cli/main.js` and `tools/static-assets/server/boot.js`
- Keep this section current whenever bumping `NODE_VERSION`, `NPM_VERSION`, host install requirements, `engines.node`, or `MIN_NODE_VERSION`

## Notes

- `docs/` and `guide/` are the public documentation website, not agent context
- `v3-docs/` contains Meteor 3.x documentation
- See [DEVELOPMENT.md](DEVELOPMENT.md) for contributor setup

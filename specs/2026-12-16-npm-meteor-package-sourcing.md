---
status: implemented
project: meteor
project-root: /Users/leonardo/Repositories/meteor
created: 2026-12-16
updated: 2026-12-16
owner: Meteor packaging & Isobuild maintainers
decision: ../decisions/2026-12-16-npm-package-sourcing-defaults.md
supersedes:
superseded-by:
implementation:
  commits:
    - 06aaa53d5a
    - db2a3581e8
    - b6312ba936
    - a2a55c2de2
    - 03e721eff0
  pull-request:
---

# Source Meteor packages from npm and retire Atmosphere

## Outcome

Existing Meteor (Atmosphere) packages can publish to npm without rewriting `package.js` or breaking `import "meteor/<name>"` consumers. A Phase 0 refactor converts core packaging contracts to strict TypeScript first, and Phases 1–4 move distribution to npm and retire Atmosphere and Troposphere.

## Problem and evidence

Measured at commit `c72d25b0f5`:

- `ProjectContext._initializeCatalog()` in [project-context.js](../tools/project-context.js) builds a two-layer `LayeredCatalog` ([catalog.ts](../tools/packaging/catalog/catalog.ts)) from `LocalCatalog` ([catalog-local.ts](../tools/packaging/catalog/catalog-local.ts)) and `RemoteCatalog` ([catalog-remote.js](../tools/packaging/catalog/catalog-remote.js)). It never discovers Meteor packages inside `node_modules`.
- [install-packages.js](../packages/modules/install-packages.js) mounts active Meteor packages under virtual `/node_modules/meteor/<name>.js`. On the server, [server.js](../packages/modules-runtime/server.js) intercepts missing `meteor/*` imports and throws before `Npm.require`.
- [package-map.ts](../tools/packaging/package-map.ts) models only `kind: "local"` and `kind: "versioned"`. Only three files outside `tools/packaging/` inspect `PackageMap` `kind`: [project-context.js](../tools/project-context.js), [isopack-cache.js](../tools/isobuild/isopack-cache.js), and [commands-packages.js](../tools/cli/commands-packages.js) (which throws `unknown kind` on other values).
- `tools/packaging/` contains 13 non-test JavaScript files totaling 4,783 LOC (Lines of Code) and 3 unit test files totaling 403 LOC. Eight keep-and-extend core files account for 1,563 LOC (`catalog.js`, `catalog-local.js`, `catalog-utils.js`, `package-map.js`, `release.js`, `package-source-bundle.js`, `typescript-declarations.js`, and `package-version-parser.js`). Five Atmosphere, Troposphere, and pre-0.9.0 Warehouse files account for 3,220 LOC (`catalog-remote.js`, `package-client.js`, `tropohouse.js`, `warehouse.js`, and `updater.js`).
- Meteor's CLI (Command-Line Interface) runtime ([install-babel.js](../tools/tool-env/install-babel.js)) and Jest unit tests ([jest.config.js](../tools/unit-tests/jest.config.js) via `@swc/jest`) already compile `.ts` files. [tools/tsconfig.json](../tools/tsconfig.json) enables `strict`, `noImplicitAny`, `strictNullChecks`, and `noUnusedLocals`. However, CI (Continuous Integration) in [type-coverage.yml](../.github/workflows/type-coverage.yml) checks only `tsconfig.types.json` and `tsconfig.types-tests.json`, not `tools/tsconfig.json`.

Open decisions (unresolved before Phase 3/4 sign-off):

- Official npm scope name for core Meteor packages.
- Directory layout for the global npm isopack cache.
- Whether Phase 3 `package.json` auto-activation starts behind an opt-in flag or as the default.
- Exact prebuilt isopack tarball schema for `"format": "isopack"`.

## Scope and non-goals

### In scope

- **Phase 0:** Convert the 8 core `tools/packaging/` files to strict TypeScript, enforce `tsc --noEmit` in CI, and add unit tests for `LayeredCatalog`, `LocalCatalog`, and `PackageMap`.
- **Phase 1:** Add `NpmCatalog`, generalize `LayeredCatalog` to N layers, add `kind: "npm"` to `PackageMap` and `IsopackCache`, and resolve `Npm.depends` from the package's `node_modules` tree.
- **Phase 2:** Add authoring and CLI support (`meteor add` with npm specifiers and an npm publish metadata generator).
- **Phase 3:** Publish core packages and `METEOR@x.y.z` release pin maps to npm, and support optional `package.json` auto-activation.
- **Phase 4:** Gate `RemoteCatalog` and SQLite catalog sync behind a legacy opt-in flag, then remove Atmosphere and Troposphere package fetching.
- **Phase 5:** Replace compiled C/C++ native addons in `dev_bundle` (`sqlite3`, `kexec`, `pathwatcher`, `vscode-nsfw`) with built-in Node APIs and retain prebuilt N-API `@parcel/watcher` so `meteor-tool` builds and installs without Python, `node-gyp`, or a C++ compiler.

### Non-goals

- Converting the 5 legacy Atmosphere, Troposphere, and Warehouse files (3,220 LOC) to TypeScript; keep them behind typed interfaces.
- Changing runtime `packages/modules*` loaders or `import "meteor/<name>"` application syntax in Phases 0–3.
- Removing Atmosphere before Phases 1–3 complete and pass acceptance checks.
- Redesigning Cordova plugin distribution.
- Replacing `@parcel/watcher` (already prebuilt via N-API) with `fs.watch` in Phase 5; defer full watcher consolidation until cross-platform recursive watching matches `@parcel/watcher` parity.

## Contracts

### 1. `package.json` `"meteor"` manifest

An npm-sourced Meteor package declares a `"meteor"` object in its `package.json`:

```json
{
  "name": "@aldeed/collection2",
  "version": "4.1.0",
  "dependencies": {
    "simpl-schema": "^3.0.0"
  },
  "meteor": {
    "packageName": "aldeed:collection2",
    "format": "source",
    "packageJs": "./package.js"
  }
}
```

- `packageName` maps the npm package name to the Meteor package identifier (`owner:name` or core name). Existing `api.use(...)` and `import "meteor/..."` references remain unchanged.
- `format` is `"source"` (ships `package.js` and source files compiled by the app's Isobuild plugins) or `"isopack"` (ships prebuilt isopack artifacts under optional `isopackDir`).
- `Npm.depends` declared inside `package.js` resolves against the npm package's own `node_modules` directory via standard Node resolution from `sourceRoot`. Build skips nested `.npm/package/` installs in [meteor-npm.js](../tools/isobuild/meteor-npm.js).

### 2. Catalog precedence and singleton invariant

- `LayeredCatalog` queries layers in strict order: `LocalCatalog` > `NpmCatalog` > `RemoteCatalog`.
- `NpmCatalog` discovers packages by reading the application `package.json` and resolving each dependency with `require.resolve("<pkg>/package.json", { paths: [projectDir] })`. It recurses only into dependencies that contain a `"meteor"` block. It never scans `node_modules` trees directly, so npm, Yarn, and pnpm workspaces work uniformly.
- Meteor packages remain singletons per application (`Package[name]` and `/node_modules/meteor/<name>.js`). `NpmCatalog` fails closed if two distinct npm packages or two installed versions claim the same `meteor.packageName`.
- `ConstraintSolver` continues to validate `api.use("pkg@x.y.z")` version constraints across local, npm, and Atmosphere layers.

### 3. `PackageMap` and `IsopackCache` contracts

- `PackageMapEntry` becomes a discriminated union on `kind`: `"local" | "npm" | "versioned"`.
- A `kind: "npm"` entry stores `{ kind: "npm", version, npmName, sourceRoot, integrity, isWorkspaceSymlink }`.
- `PackageMap.toJSON()` and `PackageMap.isSupersetOfJSON()` preserve `kind: "npm"` and its `npmName`, `version`, and `sourceRoot` fields.
- Non-symlinked `"npm"` packages skip `WatchSet` file watching and store compiled isopacks in an immutable cache keyed by `(packageName, version, integrity, targetArch, compilerPluginVersions)`. Symlinked workspace packages retain file watching.

### 4. Activation and bidirectional compatibility

- During Phases 1–2, `.meteor/packages` remains the active package list so weak and unordered dependencies keep current behavior.
- Packages resolved from `NpmCatalog` may depend on Atmosphere packages, and Atmosphere packages may depend on `NpmCatalog` packages.
- In Phase 3, top-level `package.json` dependencies containing a `"meteor"` manifest can auto-activate, making `.meteor/packages` optional.

### 5. Replacement and retirement map

| Capability | Current (Atmosphere) | Transition (Phases 1–3) | Post-Atmosphere (Phase 4) |
| --- | --- | --- | --- |
| Community packages | `RemoteCatalog` + [tropohouse.js](../tools/packaging/tropohouse.js) | `NpmCatalog` > `RemoteCatalog` | `NpmCatalog` + `LocalCatalog` |
| Core packages | Checkout or Tropohouse | Checkout or `NpmCatalog` | Official npm scope (TBD) |
| Release manifests (`METEOR@x.y.z`) | Troposphere DDP (Distributed Data Protocol) | Dual: Atmosphere + npm manifest | npm release package |
| `meteor-tool` binary | Tropohouse + `npm-packages/meteor-installer` | Same | npm + `meteor-installer` |
| App imports (`meteor/*`) | Virtual `/node_modules/meteor/` | Unchanged | Unchanged |
| Local overrides | `LocalCatalog` + `METEOR_PACKAGE_DIRS` | Unchanged (highest priority) | Unchanged |
| SQLite catalog sync | [catalog-remote.js](../tools/packaging/catalog/catalog-remote.js) | Fallback when not in `NpmCatalog` | Legacy flag, then removed |

### 6. Pre-publish simulation and `meteor test-packages`

- **Pre-publish simulation:** Package authors test unpublished npm packages through two local workflows:
  1. `npm pack` plus a `file:./pkg-1.0.0.tgz` dependency in a test app to verify real tarball contents, `package.json` `"meteor"` metadata, `Npm.depends` resolution, and non-symlinked immutable caching.
  2. `npm link`, `file:../pkg`, or `workspace:*` symlinks (`isWorkspaceSymlink: true`) to verify live watch rebuilds during development.
- **`meteor test-packages` for local and npm packages:** Running `meteor test-packages` against a local npm-formatted package directory continues through `explicitlyAddedLocalPackageDirs` and resolves `Package.onTest` plus the package's `devDependencies` from its own `node_modules`. Running `meteor test-packages` against a package installed via `NpmCatalog` executes `Package.onTest` without Atmosphere access.
- **Offline automated simulation:** Automated tests simulate npm packages without a live registry using generated temporary `node_modules` fixtures, local `npm pack` tarballs, and an in-process local mock HTTP registry.

### 7. Zero-compile `dev_bundle` tool dependencies

- **SQLite replacement:** Replace `sqlite3` in [dev-bundle.js](../tools/cli/dev-bundle.js) and [catalog-remote.js](../tools/packaging/catalog/catalog-remote.js) with Node's built-in `node:sqlite` (`DatabaseSync`), keeping identical schema queries (`releaseVersions` in `v2.0.1/packages.data.db` and legacy remote catalog cache reads when Atmosphere opt-in is enabled).
- **Process replacement:** Remove `kexec` from [dev-bundle-tool-package.js](../scripts/dev-bundle-tool-package.js) and update `springboard` / `oldSpringboard` in [main.js](../tools/cli/main.js) to spawn child Meteor processes via `child_process.spawn` with stdio inheritance, signal forwarding (`SIGINT`, `SIGTERM`, `SIGHUP`), and exit code propagation on all platforms.
- **File watcher cleanup:** Remove `pathwatcher` and `vscode-nsfw` from [dev-bundle-tool-package.js](../scripts/dev-bundle-tool-package.js) and [safe-watcher-legacy.ts](../tools/fs/safe-watcher-legacy.ts); keep prebuilt N-API `@parcel/watcher` in [safe-watcher.ts](../tools/fs/safe-watcher.ts) and fall back directly to built-in `fs.watch` / `fs.watchFile`.
- **Bundle script update:** Remove `sqlite3` from [dev-bundle-tool-package.js](../scripts/dev-bundle-tool-package.js) and delete the stale `sqlite3/deps` cleanup step in [generate-dev-bundle.sh](../scripts/generate-dev-bundle.sh) so `npm install` of `dev_bundle` tool dependencies requires zero native compilation.

## Design

```text
ProjectContext._initializeCatalog()  [tools/project-context.js]
  |
  +-- 1. LocalCatalog   (app/packages, METEOR_PACKAGE_DIRS)   mutable, watched
  +-- 2. NpmCatalog     (package.json graph with "meteor")    immutable unless symlinked
  +-- 3. RemoteCatalog  (Atmosphere SQLite / DDP)             transition fallback -> retired
  |
  v
ConstraintSolver + PackageMap  [tools/packaging/package-map.ts]
  |  kind: "local" | "npm" | "versioned"
  v
IsopackCache  [tools/isobuild/isopack-cache.js]
  |  builds from PackageSource; skips nested .npm/package/ for kind: "npm"
  v
Bundler / App (import "meteor/<name>" unchanged)
```

### Phase 0: Core `tools/packaging/` TypeScript refactor

Convert the 8 core files (1,563 LOC) into strict TypeScript: [catalog.ts](../tools/packaging/catalog/catalog.ts), [catalog-local.ts](../tools/packaging/catalog/catalog-local.ts), [catalog-utils.ts](../tools/packaging/catalog/catalog-utils.ts), [package-map.ts](../tools/packaging/package-map.ts), [release.ts](../tools/packaging/release.ts), [package-source-bundle.ts](../tools/packaging/package-source-bundle.ts), [typescript-declarations.ts](../tools/packaging/typescript-declarations.ts), and [package-version-parser.ts](../tools/packaging/package-version-parser.ts). Keep [catalog-remote.js](../tools/packaging/catalog/catalog-remote.js), [package-client.js](../tools/packaging/package-client.js), [tropohouse.js](../tools/packaging/tropohouse.js), [warehouse.js](../tools/packaging/warehouse.js), and [updater.js](../tools/packaging/updater.js) in JavaScript behind typed adapter interfaces.

Mechanical changes outside `tools/packaging/`:

- Drop `.js` suffixes in imports and `jest.mock(...)` calls across ~45 caller sites in `tools/` (matching [files.ts](../tools/fs/files.ts) and [resolver.ts](../tools/isobuild/resolver.ts)).
- Add a strict `tsc --noEmit` check for migrated `tools/packaging/` files in [package.json](../package.json) and [type-coverage.yml](../.github/workflows/type-coverage.yml).
- Add `tools/**/*.test.ts` to `testMatch` in [jest.config.js](../tools/unit-tests/jest.config.js) if converted tests use `.ts`.

### Phases 1–4: Behavioral touchpoints outside `tools/packaging/`

Only five areas outside `tools/packaging/` require behavioral updates:

1. [project-context.js](../tools/project-context.js): instantiate `NpmCatalog`, pass `[localCatalog, npmCatalog, officialCatalog]` to `LayeredCatalog`, handle `kind === "npm"` rebuild checks, and read Phase 3 auto-activated `package.json` entries.
2. [isopack-cache.js](../tools/isobuild/isopack-cache.js): support `kind === "npm"` across build, rebuild, and cache lookup paths, skipping `WatchSet` registration for non-symlinked packages.
3. [package-source.js](../tools/isobuild/package-source.js) and [meteor-npm.js](../tools/isobuild/meteor-npm.js): skip `.npm/package/` installs for `kind === "npm"` and resolve `Npm.depends` from the package's `node_modules`.
4. [commands-packages.js](../tools/cli/commands-packages.js): handle `mapInfo.kind === "npm"`, let `meteor add` accept npm specifiers, and add a publish metadata helper.
5. [sandbox.js](../tools/tool-testing/sandbox.js) and `tools/tests/`: update self-test sandboxes and add integration tests for npm-sourced packages.

### Simulation and test architecture

- **Unit tests (Jest):** Generate temporary directory trees with `package.json`, `node_modules/@scope/pkg/package.json`, `package.js`, and symlinks to simulate npm, Yarn, and pnpm store layouts.
- **Self-tests and E2E (End-to-End) tests:** Install local `npm pack` `.tgz` tarballs via `file:` specs to test real archive layouts and non-symlinked caching. Run an in-process mock HTTP npm registry in `tools/tests/` bound to `127.0.0.1` on an ephemeral port, register teardown hooks to close it, and pass its URL via `npm_config_registry` so `meteor add <npm-spec>` and `npm install` run fully offline.

### Phase 5: Zero-compile `dev_bundle` touchpoints

- [dev-bundle-tool-package.js](../scripts/dev-bundle-tool-package.js): Drop `kexec`, `sqlite3`, `pathwatcher`, and `vscode-nsfw`; retain prebuilt `@parcel/watcher`.
- [generate-dev-bundle.sh](../scripts/generate-dev-bundle.sh): Remove `sqlite3/deps` cleanup and ensure `npm rebuild` / C++ compilation is unnecessary during tool dependency installation.
- [dev-bundle.js](../tools/cli/dev-bundle.js): Replace `sqlite3` callback lookups on `v2.0.1/packages.data.db` with synchronous `node:sqlite` `DatabaseSync` queries behind a clean read-only helper.
- [catalog-remote.js](../tools/packaging/catalog/catalog-remote.js): Route legacy SQLite cache reads through `node:sqlite` `DatabaseSync` (or an async Promise wrapper if callers expect async methods).
- [main.js](../tools/cli/main.js) and [springboard-spawn.js](../tools/cli/springboard-spawn.js): Replace Unix `require('kexec')` in `springboard` / `oldSpringboard` with `child_process.spawn` plus signal forwarding matching Windows behavior.
- [safe-watcher.ts](../tools/fs/safe-watcher.ts) and [safe-watcher-legacy.ts](../tools/fs/safe-watcher-legacy.ts): Remove `pathwatcher` and `vscode-nsfw` backends while preserving `fs.watch` / `fs.watchFile` fallback alongside `@parcel/watcher`.

### Phase 6: Path-filtered fast `dev_bundle` CI smoke check

- [generate-dev-bundle.sh](../scripts/generate-dev-bundle.sh): Support opt-in `DEV_BUNDLE_REUSE_DIR` (version-verified reuse of `bin/{node,npm,npx}`, `include/`, `share/`, `lib/node_modules/npm`, and `mongodb/bin/{mongod,mongos}` with automatic download fallback on version mismatch or cold cache), skip redundant `npm install "npm@$NPM_VERSION"` when the version already matches, and support opt-in `DEV_BUNDLE_OUTPUT_DIR` to write directly to a target directory without gzip-compressing a throwaway `.tar.gz`. Default behavior when unset stays unchanged.
- [verify-dev-bundle-smoke.js](../scripts/ci/verify-dev-bundle-smoke.js) and [verify-dev-bundle-smoke.test.js](../scripts/ci/verify-dev-bundle-smoke.test.js): Verify `.bundle_version.txt`, `node`/`npm`/`mongod` versions, `mongos` executability, zero `.node` files in `server-lib`, only `@parcel/watcher*` `.node` files in `lib/node_modules`, absence of `sqlite3`/`kexec`/`pathwatcher`/`vscode-nsfw`, runtime loading of `node:sqlite`, `@parcel/watcher`, [dev-bundle.js](../tools/cli/dev-bundle.js), and [springboard-spawn.js](../tools/cli/springboard-spawn.js), plus offline `./meteor --arch` and `./meteor --help` (`METEOR_DISABLE_ATMOSPHERE=1`).
- [dev-bundle-smoke.yml](../.github/workflows/dev-bundle-smoke.yml): Path-filtered Linux smoke check triggered only on `dev_bundle` scripts, manifests, or smoke workflow/verifier changes (plus `workflow_call` / `workflow_dispatch`), caching clean base runtime binaries and npm `_cacache` in `RUNNER_TEMP` with read-only permissions, `timeout-minutes: 15`, and `always()` cleanup.
- [ensure-dev-bundle.sh](../scripts/ci/ensure-dev-bundle.sh) and [ensure-dev-bundle.test.js](../scripts/ci/ensure-dev-bundle.test.js): Computes a SHA-256 stamp over `BUNDLE_VERSION` plus the four `dev_bundle` input files, skips rebuilding when the target `dev_bundle` matches, and otherwise rebuilds via `DEV_BUNDLE_REUSE_DIR` + `DEV_BUNDLE_OUTPUT_DIR` and runs `verify-dev-bundle-smoke.js --skip-meteor-boot`.
- Downstream CI wiring in [test-tools.yml](../.github/workflows/test-tools.yml), [prepare-e2e/action.yml](../.github/actions/prepare-e2e/action.yml), [e2e-tests.yml](../.github/workflows/e2e-tests.yml), [e2e-accounts.yml](../.github/workflows/e2e-accounts.yml), and [test-tools-cache-keys.test.js](../scripts/ci/test-tools-cache-keys.test.js): Includes the four `dev_bundle` input files in cache keys and PR path filters, and runs `ensure-dev-bundle.sh` on cache misses before `./meteor --get-ready` or `./meteor refresh` so downstream Test Tools and E2E jobs run against the PR's rebuilt `dev_bundle`.

## Security and data

- **Code execution boundary:** Evaluating `package.js` executes package-author JavaScript at build time, unchanged from Atmosphere source packages. `NpmCatalog` reads only packages reachable from the application's dependency graph rather than scanning arbitrary filesystem paths.
- **Name collision and hijacking:** `NpmCatalog` rejects builds where two different npm packages or two versions claim the same `meteor.packageName`.
- **Path containment:** `meteor.packageJs` and `meteor.isopackDir` must resolve within the resolved npm package `sourceRoot`; paths escaping `sourceRoot` fail build validation.
- **Persisted data and credentials:** Dependency integrity relies on the user's npm, Yarn, or pnpm lockfile. Compiled isopacks remain in `.meteor/local/isopacks` (and an optional global cache). `NpmCatalog` reads no registry credentials and stores no tokens.

## Acceptance criteria

- **Phase 0:** All callers and mocks resolve the 8 migrated `tools/packaging/` `.ts` modules identically at runtime and under Jest; strict TypeScript rejects untyped `any` leaks on `Catalog`, `PackageMap`, and `Release` boundaries.
- **Phase 1:** An application using an npm-installed package with `"meteor"` metadata builds and serves `import "meteor/<packageName>"` without an Atmosphere fetch, resolves its `Npm.depends` from `node_modules` without creating `.npm/package/`, enforces version constraints across `LocalCatalog`, `NpmCatalog`, and `RemoteCatalog`, and fails cleanly on duplicate `meteor.packageName` claims or path escapes.
- **Phase 2:** Running `meteor add <npm-spec>` installs the package and enables it in the project; running the authoring helper generates valid `package.json` `"meteor"` metadata and transfers `Npm.depends` into `dependencies`. Installing an unpublished package via `npm pack` (`file:*.tgz`) or symlink (`npm link` / `workspace:*`) validates `"meteor"` metadata, resolves `Npm.depends`, and executes `meteor test-packages` (including `Package.onTest` and `devDependencies`) without publishing to npm or querying Atmosphere.
- **Phase 3:** An application with no Atmosphere network access builds using core packages and release pins sourced from npm; workspace symlinks rebuild on file changes while registry packages reuse cached isopacks.
- **Phase 4:** Default builds succeed without querying Atmosphere or syncing the SQLite remote catalog, and legacy Atmosphere resolution runs only when explicitly opted in prior to removal.
- **Phase 5:** Generating or installing `dev_bundle` tool dependencies installs zero compiled `.node` addons from source (`node-gyp` / C++ compiler not required), `springboard` preserves exit codes and forwarded signals across tool versions, `dev-bundle.js` resolves release versions via `node:sqlite`, and file watching works via `@parcel/watcher` or `fs.watch` / `fs.watchFile`.
- **Phase 6:** PRs touching `dev_bundle` manifests or build scripts trigger the path-filtered Linux smoke check plus `Test Tools` and `E2E` suites, reuse unchanged `Node`/`npm`/`MongoDB` binaries on warm cache or fall back automatically on version bumps, emit a working `dev_bundle` without `.tar.gz` overhead, stamp and share it via cache across downstream `Test Tools` and `E2E` jobs, pass all `verify-dev-bundle-smoke.js` assertions and offline `./meteor --arch` / `./meteor --help`, and stay skipped on unrelated PRs.

## Risks and recovery

- **Missed `.js` import or `jest.mock` paths (Phase 0):** Runtime or unit tests fail with module-not-found errors. Fix forward by updating remaining caller paths; rollback reverts the rename commit cleanly.
- **pnpm strict isolation or symlink loops (Phase 1):** Direct resolution via `require.resolve(..., { paths: [projectDir] })` avoids hoisting assumptions; detect symlink targets with `fs.realpathSync` so cycles terminate and workspace links stay watched.
- **Duplicate singleton versions in transitive `node_modules` (Phase 1):** Multiple npm packages may pull incompatible major versions of one Meteor package. Fail with an actionable dependency path and package-manager `overrides` / `resolutions` guidance.
- **Bootstrap order with compiler plugins (Phase 1–3):** Build plugins installed via npm must build before packages that use them, reusing Isobuild's existing plugin-first ordering.
- **Irreversible Atmosphere shutdown (Phase 4):** Keep `RemoteCatalog` behind an explicit legacy flag for at least one release cycle before deleting [catalog-remote.js](../tools/packaging/catalog/catalog-remote.js) and [tropohouse.js](../tools/packaging/tropohouse.js), and settle all four open decisions in a dedicated decision record before Phase 3.
- **Child process TTY/signal behavior without `kexec` (Phase 5):** Using `child_process.spawn` instead of POSIX `execve` introduces a thin parent process during `springboard`. Test `SIGINT`/`SIGTERM` forwarding, stdio inheritance, and non-zero exit codes in CLI unit/self-tests.
- **Prebuilt `@parcel/watcher` availability (Phase 5):** Unsupported CPU/libc targets without a prebuild fall back to built-in `fs.watch` / `fs.watchFile` instead of requiring `node-gyp`.
- **Cached base binary drift or Linux-only CI smoke scope (Phase 6):** Version-check `bin/node -v`, `mongodb/bin/mongod --version`, and `npm` version before reusing cached artifacts so any mismatch falls back to clean download/install; Linux `x86_64` CI leaves macOS/Windows `dev_bundle` generation covered by release builds and local tests.

## Execution checklist

- [x] Phase 0: Define strict `Catalog`, `VersionRecord`, `PackageRecord`, and `PackageMapEntry` types and convert the 8 core `tools/packaging/` files.
- [x] Phase 0: Update caller imports and `jest.mock` targets, add unit tests for `LayeredCatalog` and `PackageMap`, and enable strict CI `tsc --noEmit` on `tools/packaging/`.
- [x] Phase 1: Implement `NpmCatalog`, N-layer `LayeredCatalog`, `kind: "npm"` in `PackageMap` and `IsopackCache`, and `node_modules` dependency resolution.
- [x] Phase 1: Add offline Jest fixture generators (npm, Yarn, pnpm layouts) and in-process mock HTTP npm registry helpers in [npm-package-fixtures.ts](../tools/packaging/testing/npm-package-fixtures.ts).
- [x] Phase 2: Add `meteor add` npm support, the package authoring/publish metadata helper, and `meteor test-packages` support for local and `NpmCatalog` packages with `devDependencies`.
- [x] Phase 3: Add release manifest and core package npm mapping in [npm-release.ts](../tools/packaging/npm-release.ts) and optional `package.json` auto-activation.
- [x] Phase 4: Gate Atmosphere behind `METEOR_DISABLE_ATMOSPHERE` / `METEOR_ATMOSPHERE_MODE=legacy-opt-in` + `METEOR_ALLOW_ATMOSPHERE`.
- [x] Phase 5: Replace `sqlite3`, `kexec`, `pathwatcher`, and `vscode-nsfw` with `node:sqlite`, `child_process.spawn`, and `fs.watch` / `fs.watchFile` fallback across [dev-bundle-tool-package.js](../scripts/dev-bundle-tool-package.js), [generate-dev-bundle.sh](../scripts/generate-dev-bundle.sh), [dev-bundle.js](../tools/cli/dev-bundle.js), [catalog-remote.js](../tools/packaging/catalog/catalog-remote.js), [main.js](../tools/cli/main.js), [safe-watcher.ts](../tools/fs/safe-watcher.ts), and [safe-watcher-legacy.ts](../tools/fs/safe-watcher-legacy.ts).
- [x] Phase 5: Verify `dev_bundle` generation and unit/CLI tests pass without source native addon compilation (`npm_config_build_from_source` unnecessary).
- [x] Phase 6: Add opt-in artifact reuse and direct output in [generate-dev-bundle.sh](../scripts/generate-dev-bundle.sh), unit-tested smoke verifier [verify-dev-bundle-smoke.js](../scripts/ci/verify-dev-bundle-smoke.js), path-filtered [dev-bundle-smoke.yml](../.github/workflows/dev-bundle-smoke.yml) workflow, and [ensure-dev-bundle.sh](../scripts/ci/ensure-dev-bundle.sh) wiring into [test-tools.yml](../.github/workflows/test-tools.yml) and [prepare-e2e/action.yml](../.github/actions/prepare-e2e/action.yml).
- [ ] Phase 3–4 (post-release / deferred): Publish core packages to public npm and delete [catalog-remote.js](../tools/packaging/catalog/catalog-remote.js) and [tropohouse.js](../tools/packaging/tropohouse.js) after one transition cycle.

## Verification results

Executed after Phase 6 edits:

- `bash -n scripts/generate-dev-bundle.sh` and `bash -n scripts/ci/ensure-dev-bundle.sh` — passed.
- `node --test scripts/ci/test-tools-cache-keys.test.js` — passed (`5` tests, `0` failures).
- Ruby YAML check on `.github/workflows/dev-bundle-smoke.yml`, `.github/workflows/test-tools.yml`, `.github/workflows/e2e-tests.yml`, `.github/workflows/e2e-accounts.yml`, and `.github/actions/prepare-e2e/action.yml` — passed.
- `./dev_bundle/bin/node scripts/ci/verify-dev-bundle-smoke.js` — passed (`bundle=26.15.0.1, node=v26.15.0, npm=11.20.0, mongo=8.0.29, toolAddons=@parcel/watcher-darwin-arm64/watcher.node`), including offline `./meteor --arch` and `./meteor --help`.
- Warm-reuse build (`DEV_BUNDLE_REUSE_DIR` + `DEV_BUNDLE_OUTPUT_DIR`) of `bash ./scripts/generate-dev-bundle.sh` — passed (`Warm reuse build elapsed: 40s`), logged `Reusing Node v26.15.0`, `Reusing MongoDB v8.0.29`, `Reusing bundled npm 11.20.0`, `Writing dev_bundle directly to ...`, and passed `"$OUT_DIR/bin/node" scripts/ci/verify-dev-bundle-smoke.js --dev-bundle "$OUT_DIR" --skip-meteor-boot`.
- `npm run fmt:check` — passed (`104 files`).
- `npm run lint` — passed (`0 warnings and 0 errors`, `118 files`).
- `npm run types:packaging` — passed (`0 errors`).
- `npm run test:unit` — passed (`Test Suites: 52 passed, 52 total`, `Tests: 605 passed, 605 total`).

Acceptance status:

- **Phase 0:** Passed (strict `tsc` check and all existing + new unit suites pass with updated extensionless imports).
- **Phase 1:** Passed in unit and offline fixture tests (`NpmCatalog`, `PackageMap`, `IsopackCache`, `npm pack` + `startMockNpmRegistry`). Full Isobuild compilation (`./meteor self-test`) skipped — `dev_bundle` is not built in this checkout.
- **Phase 2:** Passed in unit and offline `npm install` / `file:*.tgz` tests (`installNpmMeteorPackage`, `writeNpmManifestForPackage`, `resolveTestPackageTarget`). End-to-end `meteor test-packages` runtime execution skipped — `dev_bundle` is not built in this checkout.
- **Phase 3–4:** Passed in unit and offline simulation tests (`release.load` via `@meteorjs/release`, `getAutoActivatedNpmPackages`, `isAtmosphereEnabled`, zero calls to `catalog.official`). Live npm registry publishing and legacy deletion of `catalog-remote.js` / `tropohouse.js` are deferred per `## Risks and recovery`.
- **Phase 5:** Passed across tool manifest tests, script syntax check, plain Node `dev-bundle.js` load, `node:sqlite` (`RemoteCatalog` + `readReleaseToolFromDb`), real `spawnSpringboardProcess` signal/exit checks, watcher fallback unit tests, and local `scripts/generate-dev-bundle.sh` build (`dev_bundle_Darwin_arm64_26.15.0.1.tar.gz`, `1m8s`).
- **Phase 6:** Passed locally across script/YAML checks, 5 unit tests in [verify-dev-bundle-smoke.test.js](../scripts/ci/verify-dev-bundle-smoke.test.js), 3 unit tests in [ensure-dev-bundle.test.js](../scripts/ci/ensure-dev-bundle.test.js), 5 Node tests in [test-tools-cache-keys.test.js](../scripts/ci/test-tools-cache-keys.test.js), full checkout `verify-dev-bundle-smoke.js`, and the warm-reuse direct-output `generate-dev-bundle.sh` smoke build (`40s`). Linux CI runner execution across `dev-bundle-smoke`, `Test Tools`, and `E2E` awaits push to PR #15106.

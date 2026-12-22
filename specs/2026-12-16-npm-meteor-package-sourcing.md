---
status: implementing
project: meteor
project-root: /Users/leonardo/Repositories/meteor
created: 2026-12-16
updated: 2026-12-22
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
    - 8bd523d04c
    - 2f8cbff428
    - 6ac0f3f5ed
    - cfd0399e73
    - ead3e0e40c
    - 5d18731d16
  pull-request: https://github.com/meteor/meteor/pull/15106
---

# Source Meteor packages from npm and retire Atmosphere

## Outcome

Meteor transitions package distribution from Atmosphere/Troposphere to npm across three progressive layers that preserve backward compatibility with `.meteor/packages`, `.meteor/versions`, and `import "meteor/<name>"` throughout the migration:

- **Layer 0 (PR #15106 — Foundation, Phases 0–7):** Strict TypeScript core packaging contracts, `NpmCatalog` (`package.json` `"meteor"` manifest for source and prebuilt `"isopack"` packages), N-layer `LayeredCatalog`, `kind: "npm"` in `PackageMap` and `IsopackCache`, `meteor add` / `publish --npm` authoring support, npm release pin manifests, Atmosphere opt-out gates, zero-compile `dev_bundle` + CI smoke checks, and Phase 7 transition alignment (`LayeredCatalog` version merging, app trust mapping, and canonical isopack schema validation). Package maintainers can dual-publish packages to npm immediately and early-adopter apps can consume them without breaking older Meteor tools on Atmosphere.
- **Layer 1 (Future PRs — Zero-touch transition):** Official `@meteorjs/catalog` versioned metadata snapshot published to npm by the Meteor release team, paired with a Tropohouse npm build fetcher and per-build checksum verification so existing apps fetch prebuilt npm isopacks transparently with zero `package.json` changes and verified Atmosphere parity.
- **Layer 2 (Future PRs — Full npm-native shift & Atmosphere retirement):** Default `package.json` + `@meteorjs/release` consumption, `meteor-tool` distribution via npm, and deletion of legacy Atmosphere/Troposphere fetching code (`catalog-remote.js`, `tropohouse.js`) after at least one transition cycle.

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

#### Layer 0 — Foundation (delivered by PR #15106)

- **Phase 0:** Convert the 8 core `tools/packaging/` files to strict TypeScript, enforce `tsc --noEmit` in CI, and add unit tests for `LayeredCatalog`, `LocalCatalog`, and `PackageMap`.
- **Phase 1:** Add `NpmCatalog`, generalize `LayeredCatalog` to N layers, add `kind: "npm"` to `PackageMap` and `IsopackCache`, and resolve `Npm.depends` from the package's `node_modules` tree.
- **Phase 2:** Add authoring and CLI support (`meteor add` with npm specifiers and an npm publish metadata generator).
- **Phase 3:** Publish core packages and `METEOR@x.y.z` release pin maps to npm, and support optional `package.json` auto-activation.
- **Phase 4:** Gate `RemoteCatalog` and SQLite catalog sync behind a legacy opt-in flag, preparing for future Atmosphere/Troposphere removal.
- **Phase 5:** Replace compiled C/C++ native addons in `dev_bundle` (`sqlite3`, `kexec`, `pathwatcher`, `vscode-nsfw`) with built-in Node APIs and retain prebuilt N-API `@parcel/watcher` so `meteor-tool` builds and installs without Python, `node-gyp`, or a C++ compiler.
- **Phase 6:** Add opt-in `dev_bundle` artifact reuse and direct output, path-filtered smoke CI, and downstream `Test Tools` / `E2E` rebuild wiring.
- **Phase 7 (Layer 0 transition alignment):** Align Layer 0 contracts with Layer 1's gradual transition via `LayeredCatalog` version merging across `NpmCatalog` and `RemoteCatalog`, explicit app-level trust mapping (`meteor.packageMap`), and canonical `"format": "isopack"` artifact validation and metadata.

#### Future PRs (documented in this spec, out of scope for PR #15106)

- **Layer 1 — Zero-touch transition:** Official `@meteorjs/catalog` snapshot schema and npm publisher, catalog snapshot reader in `LayeredCatalog`, Tropohouse npm build fetcher with per-build checksum verification, and dual-publish parity verification comparing Atmosphere vs. npm builds (`versions` and load order).
- **Layer 2 — Full npm-native shift & Atmosphere retirement:** Default `package.json` + `@meteorjs/release` resolution, `meteor-tool` distribution via npm, and deletion of legacy Atmosphere/Troposphere code ([catalog-remote.js](../tools/packaging/catalog/catalog-remote.js) and [tropohouse.js](../tools/packaging/tropohouse.js)) after a transition cycle.

### Non-goals

- Implementing Layer 1 (`@meteorjs/catalog` snapshot reader, Tropohouse npm build downloader, release pipeline publisher) or Layer 2 deletion of legacy Atmosphere/Troposphere modules inside PR #15106; those belong to follow-up PRs stacked on Layer 0.
- Converting the 5 legacy Atmosphere, Troposphere, and Warehouse files (3,220 LOC) to TypeScript; keep them behind typed interfaces.
- Changing runtime `packages/modules*` loaders or `import "meteor/<name>"` application syntax in Phases 0–3.
- Removing Atmosphere before Layers 0–1 complete and pass acceptance checks.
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

- `LayeredCatalog` queries layers in strict order: `LocalCatalog` > `NpmCatalog` > `RemoteCatalog` (extended in Phase 7 per Contract 8 to merge non-local version lists, and in Layer 1 per Contract 9 to include `@meteorjs/catalog` snapshots).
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

### 8. Layer 0 transition alignment (Phase 7)

To ensure every package published under Layer 0 is directly consumable by Layer 1 without republishing or catalog breakage, Phase 7 closes three alignment contracts inside Layer 0:

1. **Version merging across non-local layers:**
   - `LocalCatalog` remains a strict override: if a package exists in `app/packages` or `METEOR_PACKAGE_DIRS`, lower layers are shadowed completely for that package name.
   - Across non-local layers (`NpmCatalog` and `RemoteCatalog` in Layer 0, plus `@meteorjs/catalog` snapshot in Layer 1), `LayeredCatalog.getSortedVersions()` and `LayeredCatalog.getSortedVersionRecords()` merge version sets across all non-local layers after checking local shadow, deduplicating by version string and preferring the higher-priority layer on exact version matches.
   - As a result, installing `pkg@1.1.3` via npm for testing does not prevent an app constrained to `pkg@1.1.2` from resolving `1.1.2` from Atmosphere during the transition.
2. **Explicit app-level trust mapping (`meteor.packageMap`):**
   - Root application `package.json` files may declare an optional mapping from Meteor package names to trusted npm package identifiers:
     ```json
     {
       "meteor": {
         "packageMap": {
           "aldeed:collection2": "@aldeed/collection2"
         }
       }
     }
     ```
   - When `packageMap[meteorPackageName]` is configured, `NpmCatalog` accepts only the named npm package for that Meteor package identifier and fails closed with an actionable error if another npm package claims `meteorPackageName`.
   - When omitted for a package name, existing fail-closed duplicate-claim detection applies unchanged.
3. **Canonical prebuilt isopack contract (`"format": "isopack"`):**
   - Both Layer 0 (`NpmCatalog`, `meteor publish --npm`) and Layer 1 (`@meteorjs/catalog` + Tropohouse npm build fetcher) standardize on one npm artifact schema:
     - `package.json` `"meteor"` block: `{ "packageName": "<name>", "format": "isopack", "isopackDir": "./isopack", "schemaVersion": 1 }` (default `isopackDir`: `"./isopack"`).
     - `<isopackDir>/isopack.json` in `isopack-2` format with unibuild directories and optional plugin builds contained inside `<isopackDir>`.
     - Validation invariants enforced by both `NpmCatalog` parsing and `npm-package-cli.ts`: `isopack.json` `name` matches `meteor.packageName`, `isopack.json` `version` matches `package.json` `version`, and every declared build/plugin path resolves cleanly inside `isopackDir`.
     - Layer 0 hashes the normalized isopack tree (SHA-512) for deterministic `npmIntegrity` cache keys; Layer 1 additionally verifies the per-build checksum recorded in `@meteorjs/catalog` before loading or caching.

### 9. Layers 1 and 2 target architecture (future PRs)

Layers 1 and 2 stack on Layer 0's `LayeredCatalog`, `PackageMap`, `IsopackCache`, and canonical `"format": "isopack"` artifact contract without changing Layer 0 user workflows:

```text
Layer 0 + Layer 1 LayeredCatalog / Fetcher Flow:
  LocalCatalog (app/packages, METEOR_PACKAGE_DIRS)         [strict shadow override]
    |-- (miss) --> NpmCatalog (package.json graph)         [local node_modules source/isopack]
    |                \
    |                 +---> merged versions + builds ---> ConstraintSolver & PackageMap
    |                /
    |-- Layer 1 --> @meteorjs/catalog snapshot (npm)       [release-team signed snapshot]
    '-- fallback -> RemoteCatalog (Atmosphere SQLite/DDP)  [legacy fallback until Layer 2]
                         |
                         +--> selected version & platform build available via npm?
                                |-- yes -> Tropohouse downloads npm tarball & verifies checksum
                                '-- no  -> Tropohouse downloads Atmosphere build as today
```

- **Layer 1 — `@meteorjs/catalog` snapshot & Tropohouse npm fetcher:**
  - The Meteor release team's CI publishes a versioned snapshot package (such as `@meteorjs/catalog`) to npm once all pointed builds pass checksum verification.
  - Snapshot payload mirrors existing catalog collections: `syncToken` plus `collections` (`packages[]`, `versions[]`, `builds[]` carrying npm package coordinates + integrity checksum, `releaseTracks[]`, and `releaseVersions[]`).
  - Existing apps keep `.meteor/packages` and `.meteor/versions` untouched (`package.json` stays optional): `ConstraintSolver` resolves versions against the merged catalog, and Tropohouse fetches prebuilt isopacks from npm when a matching verified build exists or falls back to Atmosphere otherwise. Any byte mismatch against the catalog checksum fails closed and aborts installation.
  - Community maintainers who publish via `meteor publish --npm` ship self-contained `"meteor"` metadata under their own npm names; apps explicitly trusting them via `meteor.packageMap` resolve builds without waiting for an official snapshot update.
  - Rollout parity check: a dual-publish comparison suite publishes representative packages and their dependencies to both Atmosphere and npm and asserts identical `.meteor/versions` resolution and package load order from an empty package cache.
- **Layer 2 — Full npm-native shift, simplified TypeScript types & Atmosphere retirement:**
  - Apps default to `package.json` + `@meteorjs/release` consumption, `meteor-tool` distribution moves to npm (`npm-packages/meteor-installer`), and legacy [catalog-remote.js](../tools/packaging/catalog/catalog-remote.js) and Atmosphere paths in [tropohouse.js](../tools/packaging/tropohouse.js) are removed after at least one release transition cycle.
  - **TypeScript declarations evolution (replacing `zodern:types` and copied declaration trees):**
    ```text
    Layer 0 (Meteor 3.6 native declarations):
      package.js api.types() / package-types.json
        -> meteor types copies definitions from isopack cache into .meteor/types/

    Layer 2 (npm-native zero-copy resolution):
      Direct npm import (`import ... from "@scope/pkg"`)
        -> TypeScript resolves package.json "types" / "exports" in node_modules natively
      Legacy import (`import ... from "meteor/<name>"`)
        -> thin tsconfig.json paths or .meteor/types/ re-export shims -> node_modules/<npmName>
    ```
    In Layer 0, native `api.types()` + `meteor types` (with built-in `package-types.json` fallback in [types-generator.js](../tools/isobuild/types-generator.js)) supersedes `zodern:types` for new apps and already works on `kind: "npm"` packages without Atmosphere access. In Layer 2, packages residing in `node_modules/<npmName>` expose standard `package.json` `"types"` / `"exports"` for native zero-copy resolution, while [types-generator.js](../tools/isobuild/types-generator.js) can replace copied `.d.ts` trees with thin re-export shims or `tsconfig.json` `paths` pointing directly to `node_modules/<npmName>`.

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

### Phase 7: Layer 0 transition alignment touchpoints

- [catalog.ts](../tools/packaging/catalog/catalog.ts) and [catalog.test.ts](../tools/packaging/catalog/catalog.test.ts): Update `LayeredCatalog.getSortedVersions()` and `getSortedVersionRecords()` to respect `LocalCatalog` strict shadowing while merging deduplicated versions across non-local layers (`NpmCatalog` and `RemoteCatalog`).
- [catalog-npm.ts](../tools/packaging/catalog/catalog-npm.ts), [catalog-npm.test.ts](../tools/packaging/catalog/catalog-npm.test.ts), and [types.ts](../tools/packaging/types.ts): Add `meteor.packageMap` trust-mapping validation and enforce canonical `"format": "isopack"` checks (`isopackDir`, `schemaVersion`, `isopack.json` identity/version parity, and path containment).
- [project-context.js](../tools/project-context.js): Pass app-level `meteor.packageMap` configuration from `<projectDir>/package.json` into `NpmCatalog.initialize()`.
- [npm-package-cli.ts](../tools/packaging/npm-package-cli.ts) and [npm-package-cli.test.ts](../tools/packaging/npm-package-cli.test.ts): Emit `schemaVersion` and validate/generate the canonical `"format": "isopack"` directory layout in `writeNpmManifestForPackage()` / `generateNpmManifest()`.

### Layers 1–2: Follow-up PR touchpoints (deferred)

- **Layer 1:** Add an npm catalog snapshot reader implementing `Catalog` for `@meteorjs/catalog` (`catalog-snapshot.ts` or adapter in [catalog.ts](../tools/packaging/catalog/catalog.ts)), wire Tropohouse npm build download + per-build checksum verification in [tropohouse.js](../tools/packaging/tropohouse.js), add release-team snapshot publishing in `.github/workflows/`, and add dual-publish parity tests (Atmosphere vs. npm).
- **Layer 2:** Default apps to `package.json` + `@meteorjs/release`, distribute `meteor-tool` builds via npm, simplify [types-generator.js](../tools/isobuild/types-generator.js) to emit thin `node_modules` re-export shims for `meteor/*` imports instead of copying `.d.ts` trees, and delete [catalog-remote.js](../tools/packaging/catalog/catalog-remote.js) and legacy Atmosphere fetch paths in [tropohouse.js](../tools/packaging/tropohouse.js).

## Security and data

- **Code execution boundary:** Evaluating `package.js` executes package-author JavaScript at build time, unchanged from Atmosphere source packages. `NpmCatalog` reads only packages reachable from the application's dependency graph rather than scanning arbitrary filesystem paths.
- **Name collision and hijacking:** `NpmCatalog` rejects builds where two different npm packages or two versions claim the same `meteor.packageName`. Phase 7 adds optional app-level `meteor.packageMap` pinning in root `package.json` so a transitive dependency from another npm scope or package cannot claim a mapped Meteor package name.
- **Path containment:** `meteor.packageJs`, `meteor.isopackDir`, and canonical isopack build paths must resolve within the resolved npm package `sourceRoot` (or `isopackDir`); paths escaping the package root fail build validation.
- **Artifact integrity & persisted data:** Dependency integrity relies on the user's npm, Yarn, or pnpm lockfile; Layer 1 additionally verifies each downloaded build's SHA checksum against `@meteorjs/catalog` before loading or caching and aborts on any byte mismatch. Compiled isopacks remain in `.meteor/local/isopacks` (and an optional global cache). `NpmCatalog` reads no registry credentials and stores no tokens.

## Acceptance criteria

### Layer 0 — Foundation (PR #15106)

- **Phase 0:** All callers and mocks resolve the 8 migrated `tools/packaging/` `.ts` modules identically at runtime and under Jest; strict TypeScript rejects untyped `any` leaks on `Catalog`, `PackageMap`, and `Release` boundaries.
- **Phase 1:** An application using an npm-installed package with `"meteor"` metadata builds and serves `import "meteor/<packageName>"` without an Atmosphere fetch, resolves its `Npm.depends` from `node_modules` without creating `.npm/package/`, enforces version constraints across `LocalCatalog`, `NpmCatalog`, and `RemoteCatalog`, and fails cleanly on duplicate `meteor.packageName` claims or path escapes.
- **Phase 2:** Running `meteor add <npm-spec>` installs the package and enables it in the project; running the authoring helper generates valid `package.json` `"meteor"` metadata and transfers `Npm.depends` into `dependencies`. Installing an unpublished package via `npm pack` (`file:*.tgz`) or symlink (`npm link` / `workspace:*`) validates `"meteor"` metadata, resolves `Npm.depends`, and executes `meteor test-packages` (including `Package.onTest` and `devDependencies`) without publishing to npm or querying Atmosphere.
- **Phase 3:** An application with no Atmosphere network access builds using core packages and release pins sourced from npm; workspace symlinks rebuild on file changes while registry packages reuse cached isopacks.
- **Phase 4:** Default builds succeed without querying Atmosphere or syncing the SQLite remote catalog when opted out, and legacy Atmosphere resolution runs only when explicitly permitted prior to removal.
- **Phase 5:** Generating or installing `dev_bundle` tool dependencies installs zero compiled `.node` addons from source (`node-gyp` / C++ compiler not required), `springboard` preserves exit codes and forwarded signals across tool versions, `dev-bundle.js` resolves release versions via `node:sqlite`, and file watching works via `@parcel/watcher` or `fs.watch` / `fs.watchFile`.
- **Phase 6:** PRs touching `dev_bundle` manifests or build scripts trigger the path-filtered Linux smoke check plus `Test Tools` and `E2E` suites, reuse unchanged `Node`/`npm`/`MongoDB` binaries on warm cache or fall back automatically on version bumps, emit a working `dev_bundle` without `.tar.gz` overhead, stamp and share it via cache across downstream `Test Tools` and `E2E` jobs, pass all `verify-dev-bundle-smoke.js` assertions and offline `./meteor --arch` / `./meteor --help`, and stay skipped on unrelated PRs.
- **Phase 7:** With `pkg@1.1.3` installed in `NpmCatalog` and `pkg@1.1.2` available in `RemoteCatalog`, an app constrained to `pkg@1.1.2` resolves `1.1.2` from `RemoteCatalog` (while a matching `LocalCatalog` package still overrides all lower layers); when `meteor.packageMap` binds `"owner:pkg"` to `"@trusted/pkg"`, any conflicting claim from `"@untrusted/pkg"` fails closed with an actionable error; and `"format": "isopack"` packages reject mismatched `isopack.json` names/versions or escaped build paths while loading valid canonical artifacts deterministically.

### Future PRs (out of scope for PR #15106)

- **Layer 1 (future PRs):** Existing apps with no `package.json` changes resolve packages from `@meteorjs/catalog` + Atmosphere, download prebuilt isopacks from npm when a verified build exists, abort immediately if a single byte fails checksum verification, fall back to Atmosphere for missing builds/versions, and produce identical `.meteor/versions` and package load order across Atmosphere-only and npm-sourced runs from an empty package cache.
- **Layer 2 (future PRs):** New and migrated apps resolve releases and packages via `package.json` + `@meteorjs/release` by default, install `meteor-tool` from npm, resolve direct npm package types natively (`package.json` `"types"`) with thin `meteor/*` shims, and pass full CLI/E2E suites with [catalog-remote.js](../tools/packaging/catalog/catalog-remote.js) and Atmosphere code in [tropohouse.js](../tools/packaging/tropohouse.js) removed.

## Risks and recovery

- **Missed `.js` import or `jest.mock` paths (Phase 0):** Runtime or unit tests fail with module-not-found errors. Fix forward by updating remaining caller paths; rollback reverts the rename commit cleanly.
- **pnpm strict isolation or symlink loops (Phase 1):** Direct resolution via `require.resolve(..., { paths: [projectDir] })` avoids hoisting assumptions; detect symlink targets with `fs.realpathSync` so cycles terminate and workspace links stay watched.
- **Duplicate singleton versions in transitive `node_modules` (Phase 1):** Multiple npm packages may pull incompatible major versions of one Meteor package. Fail with an actionable dependency path and package-manager `overrides` / `resolutions` guidance.
- **Bootstrap order with compiler plugins (Phase 1–3):** Build plugins installed via npm must build before packages that use them, reusing Isobuild's existing plugin-first ordering.
- **Irreversible Atmosphere shutdown (Phase 4 / Layer 2):** Keep `RemoteCatalog` behind an explicit legacy flag for at least one release cycle before deleting [catalog-remote.js](../tools/packaging/catalog/catalog-remote.js) and [tropohouse.js](../tools/packaging/tropohouse.js), and settle all four open decisions in [Defaults for npm-sourced Meteor packages and releases](../decisions/2026-12-16-npm-package-sourcing-defaults.md).
- **Child process TTY/signal behavior without `kexec` (Phase 5):** Using `child_process.spawn` instead of POSIX `execve` introduces a thin parent process during `springboard`. Test `SIGINT`/`SIGTERM` forwarding, stdio inheritance, and non-zero exit codes in CLI unit/self-tests.
- **Prebuilt `@parcel/watcher` availability (Phase 5):** Unsupported CPU/libc targets without a prebuild fall back to built-in `fs.watch` / `fs.watchFile` instead of requiring `node-gyp`.
- **Cached base binary drift or Linux-only CI smoke scope (Phase 6):** Version-check `bin/node -v`, `mongodb/bin/mongod --version`, and `npm` version before reusing cached artifacts so any mismatch falls back to clean download/install; Linux `x86_64` CI leaves macOS/Windows `dev_bundle` generation covered by release builds and local tests.
- **`LocalCatalog` shadow vs. non-local version merge semantics (Phase 7):** Merging versions in `LocalCatalog` would allow remote/npm builds to satisfy constraints when a developer intentionally checks out a local package override. Keep `LocalCatalog` strictly shadowing and merge only across non-local layers, raising clear errors when `meteor.packageMap` rejects an unexpected npm package claim.
- **Snapshot drift or schema mismatch between Layers 0 and 1 (Layer 1):** Publish `@meteorjs/catalog` only after verifying checksums of all referenced npm tarballs against the canonical `"format": "isopack"` contract validated in Phase 7; fall back cleanly to Atmosphere when a snapshot build is absent.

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
- [x] Phase 7 (Layer 0): Implement `LayeredCatalog` non-local version merging, `meteor.packageMap` trust mapping, and canonical `"format": "isopack"` metadata/integrity checks.
- [ ] Layer 1 (future PRs — deferred): Implement `@meteorjs/catalog` snapshot schema, release publishing, Tropohouse npm build fetcher with checksum verification, and Atmosphere/npm dual-publish parity checks.
- [ ] Layer 2 (future PRs — deferred): Shift default resolution to `package.json` + `@meteorjs/release`, simplify [types-generator.js](../tools/isobuild/types-generator.js) to point `meteor/*` shims at `node_modules`, distribute `meteor-tool` via npm, and remove [catalog-remote.js](../tools/packaging/catalog/catalog-remote.js) and Atmosphere fetch paths in [tropohouse.js](../tools/packaging/tropohouse.js) after one transition cycle.

## Verification results

Executed after Phase 7 implementation (Layer 0 complete for PR #15106):

- `npm run types:packaging` — passed (`0 errors`).
- `npm run fmt:check` — passed (`104 files`).
- `npm run lint` — passed (`0 warnings and 0 errors`, `118 files`).
- `npm run test:unit` — passed (`Test Suites: 53 passed, 53 total`, `Tests: 621 passed, 621 total`).
- `./meteor --arch`, `./meteor --get-ready`, and `./dev_bundle/bin/node ./scripts/ci/verify-dev-bundle-smoke.js` — passed (`os.osx.arm64`, `bundle=26.15.0.1, node=v26.15.0, npm=11.20.0, mongo=8.0.29, toolAddons=@parcel/watcher-darwin-arm64/watcher.node`).

Previously executed on Phase 6 workflow/build edits (prior to `5d18731d16`):

- `bash -n scripts/generate-dev-bundle.sh` and `bash -n scripts/ci/ensure-dev-bundle.sh` — passed.
- `node --test scripts/ci/test-tools-cache-keys.test.js` — passed (`5` tests, `0` failures).
- Warm-reuse build (`DEV_BUNDLE_REUSE_DIR` + `DEV_BUNDLE_OUTPUT_DIR`) of `bash ./scripts/generate-dev-bundle.sh` — passed (`Warm reuse build elapsed: 40s`), passing `"$OUT_DIR/bin/node" scripts/ci/verify-dev-bundle-smoke.js --dev-bundle "$OUT_DIR" --skip-meteor-boot`.

Acceptance status:

- **Phase 0:** Passed (strict `tsc` check and all existing + new unit suites pass with updated extensionless imports).
- **Phase 1:** Passed in unit and offline fixture tests (`NpmCatalog`, `PackageMap`, `IsopackCache`, `npm pack` + `startMockNpmRegistry`). Full `./meteor self-test` Isobuild execution skipped locally — tracked in CI.
- **Phase 2:** Passed in unit and offline `npm install` / `file:*.tgz` tests (`installNpmMeteorPackage`, `writeNpmManifestForPackage`, `resolveTestPackageTarget`). End-to-end `meteor test-packages` CLI execution skipped locally — tracked in CI.
- **Phase 3–4:** Passed in unit and offline simulation tests (`release.load` via `@meteorjs/release`, `getAutoActivatedNpmPackages`, `isAtmosphereEnabled`, zero calls to `catalog.official`). Live npm registry publishing and Layer 2 deletion are deferred to future PRs.
- **Phase 5:** Passed across tool manifest tests, script syntax check, plain Node `dev-bundle.js` load, `node:sqlite` (`RemoteCatalog` + `readReleaseToolFromDb`), real `spawnSpringboardProcess` signal/exit checks, watcher fallback unit tests, and local `scripts/generate-dev-bundle.sh` build (`dev_bundle_Darwin_arm64_26.15.0.1.tar.gz`, `1m8s`).
- **Phase 6:** Passed locally across script/YAML checks, 5 unit tests in [verify-dev-bundle-smoke.test.js](../scripts/ci/verify-dev-bundle-smoke.test.js), 3 unit tests in [ensure-dev-bundle.test.js](../scripts/ci/ensure-dev-bundle.test.js), 5 Node tests in [test-tools-cache-keys.test.js](../scripts/ci/test-tools-cache-keys.test.js), checkout `verify-dev-bundle-smoke.js` (`5d18731d16`), and the warm-reuse build; Linux CI runner checks await push on PR #15106.
- **Phase 7:** Passed across unit tests in [catalog.test.ts](../tools/packaging/catalog/catalog.test.ts), [package-map.test.ts](../tools/packaging/package-map.test.ts), [catalog-npm.test.ts](../tools/packaging/catalog/catalog-npm.test.ts), and [npm-package-cli.test.ts](../tools/packaging/npm-package-cli.test.ts), strict `types:packaging`, and local `./meteor --get-ready` + `verify-dev-bundle-smoke.js` (`Layer 0` wrapped up for PR #15106).
- **Layers 1–2:** Deferred to future PRs.

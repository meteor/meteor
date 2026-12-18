---
status: accepted
project: meteor
project-root: /Users/leonardo/Repositories/meteor
created: 2026-12-16
updated: 2026-12-16
supersedes:
superseded-by:
related-specs:
  - ../specs/2026-12-16-npm-meteor-package-sourcing.md
implementation:
  commits:
    - 06aaa53d5a
    - db2a3581e8
    - b6312ba936
    - a2a55c2de2
  pull-request:
---

# Defaults for npm-sourced Meteor packages and releases

## Context

[Source Meteor packages from npm and retire Atmosphere](../specs/2026-12-16-npm-meteor-package-sourcing.md) left four open implementation choices before Phases 3 and 4: official core package naming on npm, isopack cache directory layout, Phase 3 auto-activation behavior, and prebuilt isopack directory schema.

## Decision

1. **Official core npm scope:** Publish unscoped core Meteor packages under `@meteorjs/pkg-<name>` (mapped by `defaultCoreNpmPackageName()` in [npm-release.ts](../tools/packaging/npm-release.ts)) and release pin manifests as `@meteorjs/release` (`"meteorRelease"` in `package.json`).
2. **Isopack cache layout:** Store built `kind: "npm"` isopacks in project-local `.meteor/local/isopacks` by default, with an optional shared directory via `METEOR_NPM_ISOPACK_CACHE_DIR` keyed by `<escapedPackageName>/<integrity>`.
3. **Phase 3 auto-activation opt-in:** Keep `.meteor/packages` explicit by default and enable top-level `package.json` auto-activation via `"meteor": { "autoActivateNpmPackages": true }` or `METEOR_NPM_AUTO_ACTIVATE=1`.
4. **Prebuilt isopack schema:** Reuse standard `isopack-2` directory layout at `"meteor": { "format": "isopack", "isopackDir": "./isopack" }` (default `./isopack`), loaded directly via `Isopack.initFromPath()`.

## Rejected alternatives

- **Unscoped core names on npm:** Risk name squatting and collisions with community npm packages.
- **Unconditional global `~/.meteor/npm-isopack-cache`:** Creates hidden home-directory state and requires cross-project cache eviction logic.
- **Auto-activating all top-level npm Meteor packages by default:** Risks silent behavioral changes to existing apps using weak or build-only dependencies before Atmosphere retirement.
- **Inventing a new binary archive format for `"format": "isopack"`:** Adds parser maintenance without benefit over existing `isopack-2` metadata.

## Consequences

- Existing apps keep identical behavior until they opt into `autoActivateNpmPackages` or disable Atmosphere via `METEOR_DISABLE_ATMOSPHERE=1` / `METEOR_ATMOSPHERE_MODE=legacy-opt-in`.
- Phase 3 core package publishing scripts can map every core package deterministically using `generateNpmReleaseManifest()`.
- Shared CI (Continuous Integration) caches can opt into `METEOR_NPM_ISOPACK_CACHE_DIR` without altering default local developer isolation.

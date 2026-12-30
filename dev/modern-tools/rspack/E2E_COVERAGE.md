# E2E Test Coverage

> To update this report, follow the [coverage-report guidance](/.github/skills/e2e-testing/references/coverage-report.md) in the [E2E testing skill](/.github/skills/e2e-testing/SKILL.md).

End-to-end tests using Jest + Playwright that verify Meteor apps with the Rspack bundler across frameworks, build modes, and features.

Test infrastructure lives in `tools/e2e-tests/`, with app fixtures in `tools/e2e-tests/apps/` and matching test files at `tools/e2e-tests/<name>.test.js`.

## Test Lifecycle

The Rspack fixture helper covers the phases below. The skeleton helper covers
creation, Run, Prod, Test once, Build, and Reset; it does not automatically run
the fixture helper's watch/rebuild cases. Focused regression suites select their
own phases. Check each suite's options and assertions for exceptions.

| Phase | What it does |
|-------|-------------|
| **Init** | Copies app, installs deps, adds rspack, generates config |
| **Run (dev)** | `meteor run` — asserts build artifacts, app loads, client/server hot rebuild |
| **Run (prod)** | `meteor run --production` — same checks in production mode |
| **Test** | `meteor test` — runs mocha test driver, verifies test rebuild |
| **Test once** | `meteor test --once` — runs tests to completion, checks exit code |
| **Build** | `meteor build` — verifies bundle structure (main.js, programs/server, web.browser, web.browser.legacy); shared helpers also boot the built app by default when Mongo is available |
| **Reset** | `meteor reset` — clears rspack build artifacts, caches, asset/chunk context dirs, and `.meteor/local` subdirectories |

The fixture helper checks mode-specific build artifacts and, when client checks
are enabled, the page title and body styles. The `__rspack__` development script
tag must be present in Run and absent in Prod. Skeletons check rendering/styles
according to their options. Shared built-app boot checks can be disabled with
`testBuiltApp: false` and are skipped if neither bundled MongoDB nor `MONGO_URL`
is available; those runs do not execute `afterRunBuiltApp` assertions.

### Package dependency regression

| What is covered | Test |
|-----------------|------|
| Packed `@meteorjs/rspack` consumer uses the React skeleton dependency graph, applies both `npm audit fix` and `npm audit fix --force`, retains compatible Rspack versions and valid peers, excludes the old elliptic polyfill chain, reports zero critical vulnerabilities, and builds and executes a bundle through the Rspack CLI (#14310) | `rspack-audit.test.js` |
| Fresh `meteor create --package` output completes both client and server Tinytests with the default browser driver and no browser errors, without adding a separate jQuery dependency (#14735) | `regressions/test-in-browser.test.js` |

---

## Apps

Each app lives in `apps/<name>/` and has a matching `<name>.test.js`.

### source-maps

Small TypeScript fixture for source-map correctness (#14655); focused debugging and build checks replace the default lifecycle.

| What is covered | Phase |
|----------------|-------|
| Original source paths, contents, and exact line/column mappings through an independent map consumer | Run, Build |
| Chromium breakpoints, stepping, and mapped exception frames in modern and legacy browser programs | Run |
| Lazy-loaded code and rebuilds that shift original source line numbers | Run |
| Meteor and Rspack server breakpoints, stepping, and mapped error stacks | Run |
| Debug maps for modern, legacy, and Cordova web programs, plus Rspack's emitted production maps | Build |
| Babel and SWC legacy map composition; warm Meteor caches update maps when generated JavaScript is unchanged (Rspack cache cleared) | Build (debug) |
| Debug and production bundles boot and execute eager and lazy browser code | Build |
| App paths containing spaces and Unicode; inline and external map references accepted | All |

A separate warm-Rspack-cache regression is skipped pending a fix for stale upstream maps after edits that only shift source locations; see the fixture README.

### react

Core React 19 integration with custom Meteor local directory.

| What is covered | Phase |
|----------------|-------|
| Custom `METEOR_LOCAL_DIR` (`.meteor/local-custom`) | All (env prefix) |
| Custom build dir (`_build-local-custom`) created | Run |
| `.gitignore` updated with custom local dir | Run |
| React + JSX environment detection | Run, Prod, Test, Build |
| React Compiler on React 19 through Rspack's built-in SWC transform | All |
| Automatic JSX runtime without default React imports | Run, Prod, Test, Build |
| Image assets load (generated + public + background) | Run, Prod |
| `Meteor.disablePlugins` suppresses rspack plugins | Run, Prod, Test, Build |
| Unplugin transform hook fires on first run (fresh cache) | Init |
| Unplugin factory created on cached run — #14031 regression | Run |
| Unplugin transform + buildDependencies tracking in production | Prod |
| Custom rspack config (`rspack.config.cjs`) | All |
| HMR works in dev, disabled in prod | Run, Prod |
| `ROOT_URL=/live/` prefixes scripts, styles, images, and dynamic chunks | Run, Prod |
| A standalone `NODE_ENV=development meteor build` served under `/live/` loads its lazy JavaScript chunk from `/live/build-chunks/` (#14744) | Build |
| Prefixed Rspack WebSocket connects and client edits preserve browser state through HMR | Run |
| Chunk, asset, and queried hot-update compatibility redirects preserve the prefix | Run |
| Dynamic import chunk loads through the runtime public path | Run, Prod |
| Rspack devserver port is released after `SIGTERM` (`regressions/port-cleanup.test.js`) | Run |
| Rapid server edits during slow startup and shutdown preserve the dev server, apply the final edit, allow a later client refresh, and can replace an app that stops answering IPC (`regressions/rapid-server-restarts.test.js`, #14755) | Run |
| `--port` with a host prefix derives a valid rspack devserver port (`regressions/host-prefixed-port.test.js`) | Run |
| Client test Node compatibility (`Buffer`, `buffer`, `crypto`, `timers/promises`) | Test |
| Cordova bundle stays modern when `meteor.modern` is unset (`regressions/cordova-modern-default.test.js`) | Build |

### react-router

Full-featured React Router app with custom packages, Less, and advanced rspack config.

| What is covered | Phase |
|----------------|-------|
| `METEOR_PACKAGE_DIRS` custom packages dir | All (env prefix) |
| `babel-plugin-react-compiler` configuration loads on first compilation | Init, Prod |
| 404 page routing (renders "Page Not Found") | Run, Prod |
| Less stylesheet support through Rspack without the Meteor `less` package (`white-space: break-spaces`) | Run, Prod |
| Imported nested Less is Rspack-owned and absent from Meteor's merged stylesheet | Run, Prod |
| `meteor.modules` config styles (`align-content: center`) | Run, Prod |
| Custom HTML meta tags (`theme-color`) | Run, Prod |
| Default + custom package loading | Run |
| `resolve.extensions` loading (`.jsx`) | Run |
| `rspack.config.override.js` custom plugin loading | Run, Test, Build |
| User-level `devServer.onListening` composed with meteor-rspack default | Run |
| Warnings identify the excluded file, importer and target bundle for both app directory rules | Init |
| Extensionless imports keep shared `client.js` and `server.js` files beside same-named directories in both bundles without warnings | Init, Prod, Build |
| Shared imports include nested `server/` code only in the server bundle and `client/` code only in the client bundle | Prod, Build |
| Final modern and legacy browser programs, including lazy JavaScript, and the server program retain only the matching `Meteor.isClient` or `Meteor.isServer` block marker | Build |
| React + TSX environment detection | Run, Prod, Test, Build |
| Full-app tests after development exclude stale run-mode HTML and report zero client/server failures | Test once |
| Full-app test mode (`--full-app`) | Test |
| Static assets in bundle (png, md) | Build |
| Native bcrypt executes after installation in the generated deployment bundle | Build |
| HMR works in dev, disabled in prod | Run, Prod |

Full-app test-once execution also checks that earlier dev/prod builds do not introduce uncaught client errors through stale generated HTML.

Later runs and builds may reuse compiled output, so they do not require `babel.config.js` to log another execution.

### assets

Minimal app with a local package testing asset resolution and bundling. `regressions/rspack-static-assets.test.js` boots a temporary production variant to exercise static requests. `regressions/output-cleanup.test.js` checks source preservation during production builds from ordinary, `build`, and `build-agent` parent directories.

| What is covered | Phase |
|----------------|-------|
| Local package loading (`api.addAssets`) | Run, Prod, Test, Build |
| Server-side package assets (`Assets.getTextAsync`) | Run, Prod |
| App-private folder assets (`Assets.getTextAsync`) | Run, Prod |
| Client-side package assets (`fetch('/packages/...`) | Run, Prod |
| `skipTestClient: true` (ignores client mocha tests) | Test once |
| Assets skipped by compiler source discovery (#14566) | All |
| Boot built bundle (`node main.js`) to test assets | Build |
| Source assets and other mode/local-directory contexts survive cleanup; built apps serve public assets and read private assets (#14871) | Build |
| First-build cleanup preserves symlinks at asset-context roots and inside chunk directories, including external target contents, while removing stale generated chunks | Build |
| Missing Rspack chunks/assets return uncached 404s without growing shared manifests | Build |
| Existing files and alternate URL spellings do not accumulate manifest entries | Build |
| Emitted assets and lazy chunks preserve GET/HEAD, ETag, range, and cache behavior | Build |
| Removed files, directories, and malformed/traversing paths; restored files become available again | Build |
| Client rebuild pauses and existing inline static content are preserved | Build |
| Files removed between stat and open return uncached 404s without stale response headers | Build |

### blaze

Blaze templating engine integration.

| What is covered | Phase |
|----------------|-------|
| Blaze environment detection (`isBlazeEnabled`) | Run, Prod, Test, Build |
| HMR disabled (incompatible with Blaze) | Run, Prod |
| Unimported Blaze templates at one and two nested levels compile and render, including a filename with an apostrophe | Run, Prod |
| Unimported CSS at one and two nested levels is emitted and applied | Run, Prod |
| `.meteorignore` excludes nested HTML and CSS from eager Meteor processing | Run, Prod |

### blaze-router

Focused Blaze and Galvanized Iron Router fixture that exercises the standard E2E lifecycle and reproduces the `meteor test --full-app` regression in [issue #14561](https://github.com/meteor/meteor/issues/14561). It keeps templates and styles in top-level client files; the basic Blaze fixture covers nested eager HTML and CSS. FlowRouter Extra remains covered by the existing `full-blaze` fixture because the two routers are alternatives and should not share one runtime app.

| What is covered | Phase |
|----------------|-------|
| Shared app lifecycle, including initialization, client/server rebuilds, build, and cache reset | All |
| Full-app test mode (`--full-app`) with separate client and server test modules | Test, Test once |
| Generated test client wrapper imports the Rspack bundle after eager Blaze HTML imports | Test, Test once |
| Rspack client boot marker and rendered Blaze template | Run, Prod, Test |
| Galvanized Iron Router named route matrix registration | Run, Prod, Test, Test once |
| Shared Blaze layout and route rendering | Run, Prod, Test |
| Client-side link navigation preserves the page instance | Run, Prod, Test |
| ES-module `RouteController` registry with path, query, and hash parameters | Run, Prod, Test |
| Dynamic deep-link reload and browser history restore the controller route | Run, Prod, Test |
| Route-scoped `onBeforeAction` hook and template data context | Run, Prod, Test |
| Programmatic navigation renders the configured not-found template | Run, Prod, Test |
| Client-side app test executes instead of reporting a false zero-test success | Test once |
| Rspack client boot marker is packaged in the deployable browser program | Build |
| Concurrent development and full-app test commands preserve the development `.cjs` bundle | Run, Test |
| A concurrent regular test run preserves the rebuilt development scaffold and its lazy-package HTTP route | Run, Test once |
| Transient test drivers leave the app's `.meteor/versions` unchanged while the development server stays responsive | Run, Test, Test once |
| A shared source edit reruns watch-mode tests and updates the concurrent app response without rewriting `.meteor/versions` | Run, Test |
| Normal and full-app tests use isolated `_build/test` and `_build/app-test` module directories and persistent caches in both startup orders. The full-app Blaze client renders after switching modes with warm caches. | Test |
| Full-app tests build and execute the app client with no `testModule` or a server-only `testModule` | Test |

### full-blaze

Full Blaze app with an `imports/` structure and regular `meteor test` coverage. It validates FlowRouter Extra during normal application runs, but does not reproduce issue #14561 because it does not use `--full-app`; that scenario remains additive in `blaze-router`.

| What is covered | Phase |
|----------------|-------|
| Blaze environment detection | Run, Prod, Test, Build |
| `imports/api/` test path structure | Test |
| Unimported nested Less is emitted by the existing Meteor `less` compiler | Run, Prod |
| `.meteorignore` excludes nested Less from runtime output and Meteor's merged stylesheet | Run, Prod |
| Regular test mode (`meteor test`, without `--full-app`) | Test, Test once |
| FlowRouter Extra route renders the Blaze home template | Run, Prod |
| FlowRouter dynamic imports defer compiled HTML download and registration until navigation, with templates ready before the controller executes (#14803); includes a default-bundler control and Rspack eager/lazy watch transitions | Run, Prod |
| Route-lazy Blaze templates load and render in a built Rspack app | Build (boot) |
| HMR disabled (incompatible with Blaze) | Run, Prod |

### typescript

TypeScript with SCSS, type checking, `.ts` rspack config, and `.ts` SWC config.

| What is covered | Phase |
|----------------|-------|
| TypeScript rspack config (`rspack.config.ts`) | All |
| TypeScript SWC config (`swc.config.ts`) with automatic JSX runtime | All |
| `@swc/core` type-only import for SWC config typings | All |
| Custom build dir (`build`) | All |
| Custom asset/chunk context dirs (`assets`, `chunks`) | All |
| Explicit `meteor types` command generates native package declarations before app startup | Init |
| SCSS styles support (`white-space: break-spaces`) | Run, Prod |
| Imported nested SCSS is Rspack-owned while unimported nested SCSS remains Meteor-owned | Run, Prod |
| `.meteorignore` excludes nested SCSS from both runtime output and Meteor's merged stylesheet | Run, Prod |
| TypeScript + TSX environment detection | Run, Prod, Test, Build |
| Portable build (Meteor.isDevelopment/isProduction not defined) | Run, Prod, Build |
| `Meteor.extendSwcConfig` with path aliases (`@ui/*`, `@api/*`) | All |
| `TsCheckerRspackPlugin` type checking (no errors) | Run |
| `.meteor/types` directory generated by the native core generator | Init, Run |
| Separate client/server test files | Test |
| CI: removes TsCheckerRspackPlugin (resource limits) | Init |
| Persistent cache dependency scanner parses TypeScript configs without errors | All |
| HMR works in dev, disabled in prod | Run, Prod |

### babel

Babel transpilation with custom module rules and `.mjs` rspack config.

| What is covered | Phase |
|----------------|-------|
| Custom rspack config (`rspack.config.mjs`) | All |
| Custom `NODE_ENV` compilation per phase | All (env prefix) |
| Rspack mode assertion (development/production) | Run, Prod, Test, Build |
| `Meteor.isDevelopment`/`Meteor.isProduction` defines | Run, Prod, Test, Build |
| Module rules for `.js`/`.jsx` files | Run, Prod, Test, Build |
| Module rules for `.tsx`/`.ts`/`.mts`/`.cts`/`.mjs`/`.cjs` | Run, Prod, Test, Build |
| Module rules for `.graphql`/`.gql` files | Run, Prod, Test, Build |
| Default rules negated (custom rules override) | Run, Prod, Test, Build |
| HMR works in dev, disabled in prod | Run, Prod |

### coffeescript

CoffeeScript language support.

| What is covered | Phase |
|----------------|-------|
| `.coffee` file compilation (client + server + test) | All |
| CoffeeScript-specific conditional syntax | Run, Prod |
| HMR works in dev, disabled in prod | Run, Prod |

### vue

Vue.js framework with Tailwind CSS, exact CSS delegation, and `meteor.modules` config.

| What is covered | Phase |
|----------------|-------|
| Vue single-file components | All |
| Tailwind CSS styles (`.p-8` padding) | Run, Prod |
| Deep custom client entrypoint (`client/browser/entry/main.js`) | All |
| Nested `static-html` is loaded below the custom entrypoint | Run, Prod |
| Exact CSS delegation keeps imported nested CSS in Rspack and unimported nested CSS in Meteor | Run, Prod |
| Generated `merged-stylesheets.css` confirms compiler ownership without duplicate output | Run, Prod |
| `meteor.modules` preserves an explicit CSS file for Meteor processing | Run, Prod |
| `.meteorignore` excludes nested HTML and CSS below the custom entrypoint | Run, Prod |
| Imported CSS updates through HMR without reloading the page | Run |
| HMR works in dev, disabled in prod | Run, Prod |

### solid

SolidJS framework integration.

| What is covered | Phase |
|----------------|-------|
| SolidJS compilation and rendering | All |
| HMR works in dev, disabled in prod | Run, Prod |

### svelte

Svelte framework integration.

| What is covered | Phase |
|----------------|-------|
| Svelte compilation and rendering | All |
| HMR works in dev, disabled in prod | Run, Prod |

### monorepo

Monorepo structure with app in a subdirectory, exercised through the full npm
workspace lifecycle and a focused Yarn Classic initialization smoke test.

| What is covered | Phase |
|----------------|-------|
| Monorepo layout (`app/` subdirectory) | All |
| npm workspace auto-install keeps the lockfile at the root | Init |
| Yarn Classic workspace auto-install keeps the lockfile at the root | Init |
| Custom rspack config (`rspack.config.cjs`) | All |
| `rspack.config.override.cjs` custom plugin loading | Run, Test, Build |
| Static assets in bundle (png, md, icon, manifest) | Build |
| Service worker in production build (`sw.js` found in bundle tree) | Build |
| Service worker file served (`/sw.js`) | Run |
| Service worker registers, activates, controls page | Run |
| Service worker runtime caching (images) | Run |
| Service worker precaching (`/icon.png` via `additionalManifestEntries`) | Run |
| Service worker stability (`sw.js` not rewritten on rebuild) | Run |
| Service worker regenerated on restart (`sw.js` changed between runs) | Run, Prod |
| PWA manifest linked and fields validated | Run |
| Meta tags (`theme-color`) | Run |
| HMR works in dev, disabled in prod | Run, Prod |

### pnpm-monorepo

Meteor app inside a pnpm workspace monorepo, with shared code in `workspace:*` packages compiled through Rspack. Meteor app lives at `apps/app/`.

| What is covered | Phase |
|----------------|-------|
| pnpm workspace layout (`apps/` + `packages/`, Meteor app at `apps/app`) | All |
| `corepack pnpm install` at workspace root | Init |
| `workspace:*` dependency linking between local packages | All |
| `meteor.autoInstallDeps: false` (pnpm owns npm install) | All |
| Workspace package sources compiled by Rspack (`compileWithRspack`, `resolve.symlinks: false`) | All |
| Workspace packages render on client (`@example/ui`, `@example/shared`) | Run, Prod |
| Workspace packages load on server (`@example/shared`, `@example/server`) | Run, Prod |
| Compiled workspace packages available in tests | Test |
| Transitive npm dependency resolution through pnpm store (`color` tree) — client | Run, Prod |
| Transitive npm dependency resolution through pnpm store (`color` tree) — server | Run, Prod |
| Transitive npm dependency resolution through pnpm store (`color` tree) — tests | Test |
| Built app boots; workspace packages + `color` tree imported in production bundle | Build |
| HMR works in dev, disabled in prod | Run, Prod |

### workspace

Minimal Meteor app with two external npm workspaces and an internal command tarball;
Build only, without Rspack. POSIX symlinks; Windows command shims are not covered.
Covered by `workspace-bin-portability.test.js`.

| What is covered | Phase |
|----------------|-------|
| npm installs the command as a real directory and both workspaces as external symlinks | Init |
| Relative and absolute workspace `.bin` links resolve to the packaged command or copied second workspace after source removal | Build |
| Commands retain executable mode and read their package-relative JSON resources | Build |
| Links survive server runtime dependency installation | Build |
| Built server invokes both workspace commands at request time and returns `portable:cross-portable` to Chromium | Build |

### server-only

Server-only app (no client entry point).

| What is covered | Phase |
|----------------|-------|
| No client bundle (client skipped) | All |
| No client tests (test client skipped) | Test |
| Server entry loads (`server/main.js loaded`) | Run |
| Server Rspack process exits before first compilation and Meteor fails promptly | Run |
| `.meteorignore` negation re-includes a test file an earlier pattern ignored (`regressions/meteorignore-negation.test.js`, [#14742](https://github.com/meteor/meteor/issues/14742)) | Test once |
| User `METEOR_IGNORE` overrides file patterns in Rspack children with a root `test/` directory while internal root and per-entrypoint ignores stay in meteor-tool (`regressions/meteorignore-negation.test.js`) | Test once |

### legacy

Minimal app with separate modern, legacy, and Cordova entries. `legacy.test.js` runs the shared lifecycle; `regressions/architecture-entrypoints.test.js` covers the architecture configuration matrix. See the fixture README for manual use.

| What is covered | Phase |
|----------------|-------|
| Shared lifecycle: development/production client and server rebuilds, watched tests, tests once, deployed bundle, and reset | All |
| With a root `test/` data directory, separate legacy test module executes an alias configured only for `Meteor.isLegacy`, its loader, plugin constant, and async chunk, then reruns after a source edit | Test |
| Full-app tests render each browser's app entry and pass its matching test module, including the legacy-only configuration, after running development mode | Test |
| Distinct client entries in production/debug bundles, covering `client`, `modern`, `legacy`, `web.browser.legacy`, and `web.cordova` | Build |
| Legacy TypeScript imports use an alias configured only for `Meteor.isLegacy`, a custom loader, DefinePlugin constant, and asynchronous chunk | Run, Prod, Build |
| Legacy CSS and emitted SVG assets load from its Rspack output; legacy styles do not affect the modern page, including after switching from development to full-app tests | Run, Prod, Test, Build |
| Raw legacy Rspack bundle/runtime, async chunks, and Meteor-linked application output parse as ES5 after compiling modern TypeScript syntax | Build |
| Browser programs render the correct modern/legacy entry for each user agent, report `Meteor.isModern`, and exercise the legacy dependency's fallback without browser errors (Chromium) | Run, Prod, Build |
| Explicit `false` architecture entries suppress app JavaScript; omitted entries fall back to the Rspack client | Build |
| Development serves modern/legacy separately, reloads legacy after a source edit, and skips an excluded Cordova entry that cannot compile | Run |
| Empty Rspack config with shared npm imports and `nodeModules.recompile`: production programs isolate the React app and legacy stub, and both pages render browser information after booting the bundle, including helpers introduced by Meteor's legacy recompilation | Build |

### Focused server runtime regressions

`server-runtime.test.js` reuses isolated temporary copies of the
`server-only` fixture without modifying its normal lifecycle coverage.

| What is covered | Phase |
|----------------|-------|
| Absolute external `METEOR_LOCAL_DIR` outside the app | Run |
| `Assets` and `Npm` wrapper globals visible to server bundle code | Run |
| Development server bundle stays outside Meteor's linked `app.js` payload | Run |
| Delayed server import of a previously unused Meteor package | Run |
| CommonJS development server bundle under a `type: module` app | Run |
| Node Inspector attach, pauses, breakpoint, source map, and mapped stack | Run |

### Focused root-ignore regressions

`regressions/root-ignore.test.js` creates a minimal Rspack app and runs in the
`regressions` CI group.

| What is covered | Phase |
|----------------|-------|
| A root `test/` data directory does not hide generated `_build/test/` entry points ([#14514](https://github.com/meteor/meteor/issues/14514)) | Test once |
| Explicit client `testModule` and eager server discovery each execute a named test with `1 passing`, without `--full-app` | Test once |

### tla

Minimal top-level await fixture.

| What is covered | Phase |
|----------------|-------|
| `meteor run` waits for macrotask top-level await before running `Meteor.startup` hooks ([#14806](https://github.com/meteor/meteor/issues/14806)) | Run |
| `meteor test --full-app --once` waits for macrotask top-level await before running server app tests | Test once |
| Exit-code-zero `0 passing` regression is rejected by explicit `1 passing` assertion | Test once |
| Absolute project paths containing a `private` segment still discover eager tests ([#14688](https://github.com/meteor/meteor/issues/14688)) | Test once |

### native-react

React app using both Rspack and Capacitor, with web-only native lifecycle coverage.

| What is covered | Phase |
|----------------|-------|
| Local `@meteorjs/rspack` and `@meteorjs/capacitor` packages linked into the app | Init |
| `meteor types` + `tsc` resolve Capacitor exports, `Meteor.isCapacitor`, WebApp hooks and npm configuration types | Init |
| TypeScript runtime flag helper is compiled and rendered in the browser | Run, Prod |
| `meteor add-platform android` installs Capacitor 9 core, CLI and platform packages and creates `android/` | Init |
| `meteor add-platform ios` creates a Swift Package Manager project containing the local Meteor native runtime | Init |
| Manual dependency mode prints commands and prevents native preparation; `meteor update --npm` repairs missing tools without scaffolding or syncing | Init |
| `.meteor/platforms` and Capacitor `.gitignore` entries are updated | Init |
| `meteor run android` includes `web.cordova`, transforms it into `_build/native-dev`, and runs `cap sync` | Run |
| Native simulator launch is skipped via `METEOR_CAPACITOR_SKIP_NATIVE_RUN` | Run, Prod |
| Official Capacitor plugin imports and web runtime behavior (`Device.getInfo()` web success, `App.getInfo()` web unavailable) | Run, Prod |
| Rspack dev artifacts and Capacitor webDir artifacts coexist under `_build` | Run |
| Client and server rebuilds work during native dev run | Run |
| `meteor run android --production` prepares `_build/native-prod` and syncs Android assets | Prod |
| Production client and server rebuilds work with the native run target | Prod |
| Native directory and tarball builds transform and sync Meteor assets, run the selected native builder, and collect native artifacts in the output directory | Build |
| Release AAB export preserves the Gradle bundle byte for byte. Verification rejects unsigned Gradle output without a JAR manifest and bundles signed by a different alias in the same keystore. | Build |
| `--packageType` overrides the configured Android format; omitting the flag keeps the configured value | Build |
| Builds for multiple platforms run sequentially; omitted selection builds configured platforms and leaves other native directories alone | Build |
| Signing passwords reach the builder and are excluded from generated runtime configuration and captured build output | Build |
| Directory and tarball native builds preserve the requested server URL and path prefix in runtime, DDP, configuration, and synchronized assets | Build |
| Native builds require an explicit server URL and accept `MOBILE_ROOT_URL`; web-only builds skip native synchronization | Build |
| A nonzero `cap sync` exit fails `meteor build` instead of reporting a successful native build | Build |
| Native builder failure or missing fresh output fails `meteor build`, even when stale artifacts exist | Build |
| `meteor reset` clears generated Rspack and Capacitor build artifacts but keeps native project sources | Reset |
| Repeated native run does not reinstall Capacitor deps | Run |

The Capacitor suite also reuses the Blaze fixture to check helpers and click
handlers during bundled native development, followed by a plain web run with
generated native HTML present. Editing `imports/ios/` updates the running client.
Writes inside the default `ios/` project and a project selected at `native/apple shell [v1]/`
by the iOS run flags stay out of the rebuild. A web-only production build also
omits native files under `public/` and includes a similarly named sibling asset.
A livereload case selects the mobile client without
the optional HMR packages,
edits a Blaze template, and checks the updated content and working click handler
without manually reloading. Concurrent client and server edits then update the
client and the method result over DDP. The browser assertions exercise the built client;
device and HCP assertions remain in the Maestro suite.

Packaging tests replace the native builder with a test process. Meteor
compilation, asset transformation, and `cap sync` still run. Use the native
toolchains and signing configuration to verify release artifacts separately.

---

## Skeletons

Tested via `skeleton.test.js` using `meteor create --<skeleton>`. Each skeleton verifies: app creation, dev run, production run, test once, build, and reset.

| Skeleton | Port | Language | Extra coverage |
|----------|------|----------|----------------|
| angular | 3213 | TypeScript | |
| apollo | 3201 | JSX | React 19.2 dependencies |
| babel | 3212 | JSX | React 19.2 dependencies |
| bare | 3219 | JS | No title/style checks, no client tests, skip build cache check |
| blaze | 3202, 3216 | JS | Path-prefixed `ROOT_URL` (`/app`, port 3216): Rspack dev script injected under the prefix and client code running, dev + prod (#14716) |
| chakra-ui | 3203 | JSX | React 19.2 dependencies; no body style checks (custom UI library) |
| coffeescript | 3211 | CoffeeScript | React 19.2 dependencies |
| full | 3204 | JS | `imports/api/` test structure; wildcard 404 route renders with no deprecation notice in the console (Run) |
| pnpm | 3222 | JS + TypeScript workspace package | pnpm workspace root with Meteor at `apps/app`; default auto-install behavior with no explicit `autoInstallDeps`; root install via Corepack/bundled npx fallback; automatic pnpm bump of an outdated Rspack dependency; `workspace:*` linking; transitive pnpm-store resolution; local tarball dependency validation without false warnings; nested app lifecycle; built-app boot; workspace dependencies preserved by reset |
| pwa | 3214, 3215 | JS | Manifest link + templated `manifest.webmanifest`; skeleton's own service worker controlling the page across reload (dev `/sw.js?dev=1`, prod `/sw.js`); prod app shell loads with the server down; a data fetch to a navigation-cached URL reaches the network instead of the cached page (PRECACHE-only fallback); manifest, worker and offline checks repeated under a path-prefixed `ROOT_URL` (`/app`, port 3215, production only: the dev boilerplate injects the Rspack client script unprefixed) |
| react | 3205 | JSX | React 19.2 dependencies, automatic JSX runtime via `.swcrc`, custom body styles |
| solid | 3206 | JS | |
| svelte | 3207 | JS | |
| tailwind | 3208 | JSX | React 19.2 dependencies; Tailwind `bg-gray-100` styles (dev + prod color formats) |
| typescript | 3209 | TypeScript | React 19.2 dependencies and type definitions; TypeScript 7 native `tsgo` diagnostics; TSX edits preserve React state, the browser document, and server PID while server edits restart and execute new code (Run); installs the packed npm candidate for this unpublished output-tracker regression, including in the release lane; the TypeScript app fixture retains published-package coverage |
| typescript-tailwind | 3221 | TypeScript | React 19.2 dependencies and type definitions; TypeScript 7, native `tsgo`, Tailwind 4, and PostCSS |
| vue | 3210 | JS | |

---

## NPM Package Compatibility

Several apps import specific npm packages to verify that Meteor + Rspack handles different module formats and edge cases without errors. The app boots successfully only if these imports resolve correctly.

### legacy (`apps/legacy/`)

These dependencies are installed only in the temporary variant used by `regressions/architecture-entrypoints.test.js`.

| Package | File | Reason |
|---------|------|--------|
| `ua-parser-js` | `imports/browser-info.ts` | Shared npm import in separate modern/legacy compilations with the reporter's `nodeModules.recompile` setting; browser output is checked with default Rspack configuration |
| `@datadog/browser-rum` | `client/npm-modern.tsx`, `client/npm-legacy.ts` | Browser SDK and its transitive imports execute in both entrypoints without initializing telemetry; exposes missing helper imports after Meteor recompiles the legacy bundle. Its BigInt syntax is outside the fixture's ES5 checks |
| `react` + `react-dom/client` | `client/npm-modern.tsx` | The built modern page renders React while the legacy program excludes React DOM and renders its own stub |

### react-router (`apps/react-router/server/main.js`)

| Package | Reason |
|---------|--------|
| `s3mini` | ESM-only package (no CJS fallback) |
| `@modelcontextprotocol/sdk/client/streamableHttp.js` | ESM subpath export (deep path into ESM package) |
| `bcrypt` | Runs with the default server externals in development and with opt-in native addon detection in the installed production bundle |
| `puppeteer` | Large ESM-compatible package with complex dependency tree (`server/browser-tests/browser.app-test.js`) |

### monorepo (`apps/monorepo/app/`)

| Package | File | Reason |
|---------|------|--------|
| `pino` + `pino-pretty` | `server/main.js` | ESM-first logger; `pino-pretty` uses `thread-stream` which has worker file resolution issues — needs `Meteor.compileWithMeteor(["thread-stream"])` in rspack config |
| `grubba-rpc` | `server/main.js` | Untranspiled npm dependency — needs `Meteor.compileWithRspack(["grubba-rpc"])` to compile it through rspack |
| `node:buffer` | `imports/api/links.js` | Node.js built-in via `node:` protocol in shared client/server code — must be ignored on client without errors |
| `@react-email/components` | `imports/emails/TestEmail.jsx` | JSX-heavy ESM package with many subpath exports |
| `workbox-webpack-plugin` + `webpack` | `rspack.config.cjs` | GenerateSW compatibility with Rspack; declares Workbox's Webpack peer explicitly for Yarn Classic installs |

### pnpm-monorepo (`apps/pnpm-monorepo/packages/domain/`)

| Package | File | Reason |
|---------|------|--------|
| `color` | `packages/domain/src/index.js` | npm dependency of a `workspace:*` package, pulling a multi-level transitive tree (`color-convert`, `color-name`, `color-string`, `simple-swizzle`, `is-arrayish`) — pnpm does not hoist these to the app, so it validates transitive resolution through the pnpm store |

### pnpm skeleton (`tools/static-assets/skel-pnpm/packages/domain/`)

| Package | File | Reason |
|---------|------|--------|
| `color` | `packages/domain/src/index.js` | Verifies a generated `workspace:*` package can resolve its non-hoisted transitive dependency tree through the pnpm store |

### react (`apps/react/plugins/demo-unplugin.js`)

| Package | File | Reason |
|---------|------|--------|
| `unplugin` | `plugins/demo-unplugin.js` | Unplugin transform hook integration validates rspack cache tracks plugin dependency files (#14031) |
| `meteor-node-stubs` (`buffer`, `crypto`) and `isomorphic-timers-promises` | `tests/main.js` | Browser implementations and global `Buffer` support for client tests |

### native-react (`apps/native-react/capacitor.config.js`)

| Package | Reason |
|---------|--------|
| `@meteorjs/capacitor` | `defineConfig` API, Meteor native/runtime context, and Capacitor defaults |
| `@capacitor/device` | Official Capacitor plugin import and web implementation (`Device.getInfo()` returns `platform: "web"`) |
| `@capacitor/app` | Official Capacitor plugin import and handled web unavailability for `App.getInfo()` |

### babel (`apps/babel/server/apollo.js`)

| Package | Reason |
|---------|--------|
| `@apollo/server` | ESM-first GraphQL server |
| `@apollo/server/express4` | ESM subpath export (middleware from deep path) |
| `graphql` | Peer dependency, dual CJS/ESM package |

### typescript (`apps/typescript/rspack.config.ts`, `apps/typescript/swc.config.ts`)

| Package | Reason |
|---------|--------|
| `node:module` (`createRequire`) | Node.js built-in in a `.ts` config file — tests CJS interop via `createRequire(import.meta.url)` in an ESM context |
| `@swc/core`, `@rspack/core` | Type-only import (`import type { Config }`, `import type { Configuration }`) — provides typings for configs, verifies the cache dependency scanner correctly parses TS syntax |

---

## Feature Coverage Matrix

Where each feature is tested across apps and skeletons.

| Feature | Apps | Skeletons |
|---------|------|-----------|
| HMR (dev) | react, react-router, babel, coffeescript, vue, solid, svelte, monorepo, pnpm-monorepo, typescript | typescript |
| `ROOT_URL` path-prefix routing | react | |
| HMR below a `ROOT_URL` prefix without a full-page reload | react | |
| Dynamic chunk public path | react | |
| Compatibility redirects with query strings | react | |
| HMR disabled (prod) | all apps with HMR | |
| HMR incompatible | blaze, full-blaze | |
| Custom rspack config | react (.cjs), react-router, babel (.mjs), monorepo (.cjs), typescript (.ts) | |
| Custom SWC config (.ts) | typescript | |
| Config override file | react-router, monorepo | |
| User-level `devServer.onListening` composition | react-router | |
| Custom build dir | react, typescript | |
| Custom asset/chunk context dirs | typescript | |
| Custom env vars | react (METEOR_LOCAL_DIR), react-router (METEOR_PACKAGE_DIRS), server-only regression (absolute external METEOR_LOCAL_DIR) | |
| Path-prefixed `ROOT_URL` (`ROOT_URL_PATH_PREFIX`) | | blaze |
| Static asset bundling | react-router, monorepo (png, md, icon, manifest) | |
| Less styles and exact nested ownership | react-router (Rspack), full-blaze (Meteor) | |
| SCSS styles and exact nested ownership | typescript | |
| Tailwind CSS | vue (PostCSS) | tailwind |
| PWA (manifest, service worker, offline app shell) | | pwa |
| Image asset loading | react | |
| 404 routing | react-router, blaze-router | |
| Meta tags | react-router, monorepo | |
| Babel compiler plugin | react-router | |
| React Compiler through built-in SWC | react | |
| React 19.2 | react | apollo, babel, chakra-ui, coffeescript, react, tailwind, typescript, typescript-tailwind |
| Automatic JSX runtime | react | react |
| TypeScript type checking | typescript | typescript (`tsgo` loading, diagnostic, watch), typescript-tailwind (`tsgo`) |
| Meteor.disablePlugins | react | |
| Unplugin transform with cache (#14031) | react | |
| Custom package dirs | react-router | |
| CoffeeScript compilation | coffeescript | coffeescript |
| Server-only (no client) | server-only | |
| Architecture-specific entrypoints and legacy application syntax/runtime | legacy | |
| Rspack process cleanup | react | |
| Server bundle excluded from Meteor linker payload | server-only regression | |
| `Assets`/`Npm` server globals in the dev bundle | server-only regression | |
| Delayed server Meteor package import | server-only regression | |
| Monorepo layout | monorepo, pnpm-monorepo | pnpm |
| Source-independent workspace executable links (POSIX) | workspace | |
| Workspace-aware Rspack dependency auto-install | monorepo (npm, Yarn Classic) | pnpm |
| pnpm workspace (`workspace:*` packages, `corepack pnpm install`) | pnpm-monorepo | pnpm |
| Transitive npm dependency resolution (pnpm store) | pnpm-monorepo | pnpm |
| First-compilation process failure | server-only | |
| Full-app test mode | react-router, blaze-router, tla | |
| Concurrent Rspack mode isolation | blaze-router | |
| Full-app client without a client test module | blaze-router | |
| Blaze router compatibility | blaze-router (Galvanized Iron Router routes, controllers, hooks, and layout), full-blaze (FlowRouter Extra) | |
| Top-level await in full-app tests | tla | |
| Module rules override | babel | |
| Custom NODE_ENV compilation | babel | |
| Portable build (no isDev/isProd defines) | typescript | |
| Source-map paths, contents, exact breakpoint/step/exception locations, lazy code, and rebuilds | source-maps | |
| Modern, legacy, and Cordova web source maps in built output | source-maps | |
| `Meteor.extendSwcConfig` (path aliases) | typescript | |
| Exact stylesheet delegation | react-router (Less), typescript (SCSS), vue (CSS) | |
| Deep custom client entrypoint | vue | |
| Nested eager static HTML | vue | |
| Nested eager Blaze templates | blaze | |
| Nested eager stylesheets | blaze (CSS), full-blaze (Less), typescript (SCSS), vue (CSS) | |
| `meteor.modules` config (preserve files for Meteor) | react-router, vue | |
| `meteor reset` cleanup | apps using the shared lifecycle tests | all skeletons |
| Skeleton creation | | all 16 tested skeletons |
| Body style assertions | | react, tailwind (custom); most others (default) |
| Custom .gitignore entries | react | |
| ESM-only packages | react-router, monorepo, babel | |
| ESM subpath exports | react-router, babel | |
| Native bindings (C++ addon) | react-router | |
| Native detection false-positive override (`compileWithRspack`) | react-router | |
| `node:` protocol imports | monorepo, typescript | |
| Untranspiled npm deps (`compileWithRspack`) | monorepo | |
| Worker resolution (`compileWithMeteor`) | monorepo | |
| Service worker (Workbox GenerateSW) | monorepo | |
| Service worker stability (no rewrite on rebuild) | monorepo | |
| Service worker regenerated on restart | monorepo | |
| Service worker in production build | monorepo | |
| Service worker runtime caching (images) | monorepo | |
| Service worker precaching (`additionalManifestEntries`) | monorepo | |
| PWA manifest | monorepo | |
| Capacitor native web lifecycle | native-react | |
| Official Capacitor plugin import/runtime behavior | native-react | |
| `web.cordova` to Capacitor webDir transform | native-react | |
| Native simulator launch bypass | native-react | |
| Cordova native build bypass for Capacitor | native-react | |
| Local package loading (`api.addAssets`) | assets | |
| Server/App-private assets (`Assets.getTextAsync`) | assets | |
| Client package assets (`fetch`) | assets | |
| `skipTestClient: true` test helper option | assets | |
| Assets skipped by compiler source discovery (#14566) | assets | |
| Boot built bundle (`node main.js`) to test assets | assets | |
| Rspack static-file failures and bounded manifest state | assets | |
| Production cleanup preserves source assets, symlinks and other output contexts under `build` ancestors (#14871) | assets | |

The React Router fixture includes a JavaScript-only package with a `binding.gyp` native detection marker. It forces that package through `Meteor.compileWithRspack`, executes it in development and production, and verifies that its source marker is present in the generated server bundle. This proves that the helper changes bundling behavior rather than only changing detector output.

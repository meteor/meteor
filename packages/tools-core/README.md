# tools-core

The tools-core package exposes helpers for managing modern tools in Meteor, providing modules for npm, log, process management, and so on; and exporting them from a Meteor package rather than being directly tied to the Meteor tool.

These helpers will be useful to integrate a modern bundler like Rspack and a native solution like CapacitorJS.

## Registering a platform provider

An Atmosphere package declares its targets in `package.js` so Meteor can select
the required web architectures before compiling the app and its dependencies.
For example, a desktop preview tool can reuse the browser client:

```js
Package.registerToolExtension({
  id: 'example:preview',
  apiVersion: '1.0',
  platforms: [{
    name: 'preview', provider: 'preview', kind: 'desktop',
    aliases: ['example:preview'], buildTargets: ['web.preview'],
    nativeProjectDir: 'preview', nativeProjectMarker: 'preview.config.js',
  }],
  buildTargets: [{ name: 'web.preview', baseArch: 'web.browser' }],
  capabilities: { run: true, build: true, addPlatform: true, removePlatform: true },
});
```

The declaration describes the platform. Register a build plugin separately
with `Package.registerBuildPlugin` and include `tools-core` in its `use` list.
The plugin owns dependency setup, synchronization, process cleanup and packaging.

- `Plugin.getPlatforms()` lists configured platforms. For `meteor run`, use
  `createMeteorToolContext({ provider: 'preview' }).platform` to get the first
  matching native target by its canonical name. For builds, check the explicit
  `context.options.platforms` filter before falling back to configured platforms.
  Skip native packaging for `--server-only`.
- `Plugin.getBuildOutputContext()` describes the current bundle when available.
  Register `Plugin.onBuildOutputReady(({ outputPath, webArchs }) => { ... })`
  to consume files after the bundle is written. Meteor awaits the callback for
  that build. Schedule launches separately if they need a running server.
- `await Plugin.getNativeProjectDirs(appDir, getNativeCommandEnv, warn)` resolves
  native directories for `Plugin.excludeAppDirectories`. A `nativeProjectMarker`
  prevents an existing directory without that file from being treated as a native
  project. Declare `appRootFiles` on the extension when Rspack needs to leave
  specific app-root files visible to an Isobuild compiler.

See the [example provider in the CLI self-tests](../../tools/tests/tool-extensions.js)
and the [Capacitor build plugin](../capacitor/capacitor_plugin.js) for a full lifecycle.

## Scoping source exclusions to replacement entrypoints

Integrations that replace application entrypoints can use
`setMeteorAppIgnore(patterns, { root: true, entrypoints })` from `lib/meteor.js` to exclude
their original sources only when Meteor builds those replacement modules:

```js
setMeteorAppIgnore('client/** !client/*.html', {
  root: true,
  entrypoints: ['_build/client-meteor.js'],
});
```

Other architecture-specific main or test modules keep Meteor's normal source
compilation. Use resolved, app-relative module paths. Without `entrypoints`,
the patterns apply to all architectures. `root: true` matches paths from the app
root only, so `test/**` does not also exclude `_build/test/**`. Without `root`,
patterns retain their recursive, per-directory behavior. Both scopes append
patterns and preserve the last occurrence of each pattern. Root-scoped rules
follow `.meteorignore` and recursive exclusions; within each scope, global rules
precede entrypoint-specific rules.

`setMeteorAppEntrypoints({ mainModule, testModule })` accepts architecture maps alongside the existing client/server shortcuts. Map entries replace only the specified keys and preserve `false` values. Integrations can also restrict a development script to selected browser programs with `setMeteorAppCustomScriptUrl(url, { archs: ['web.browser'] })`; omitting `archs` keeps the existing behavior of injecting it into every browser program.

Build plugins can also call `Plugin.excludeAppDirectories(directories)` for
generated directory trees. The compiler and linter skip those directories
during app discovery, including asset collection under `public/` and `private/`.
Each path is a literal directory name, either absolute or relative to the app root.

## Declaring required npm dependencies

Atmosphere packages that need the host app to install (or stay above a minimum
version of) one or more npm packages can use the shared engine in
`lib/deps.js`. The engine handles both `meteor.autoInstallDeps=true` (default)
and `meteor.autoInstallDeps=false` paths, so consumers ship only data. When
automatic installation is disabled, the warning includes both the manual
install command and the setting to re-enable automatic management.

The engine detects npm, Yarn, and pnpm from the workspace manifest and
lockfiles. Installs run from the Meteor app directory so the package manager
updates the app's dependencies and the workspace's lockfile. Manual guidance
includes both paths and commands for the detected manager; unsupported
managers are left for the user to run. Dependencies declared with `file:`,
`link:`, `portal:`, or `workspace:` are checked against their installed version.

```js
const { ensurePackageDependencies } = require('meteor/tools-core/lib/deps');

await ensurePackageDependencies({
  packageId: 'my-tool-core',          // stable id, used for dedup
  packageLabel: 'My Tool',            // shown in logs
  dependencies: [
    { name: 'my-tool-runtime', version: '2.0.0', dev: false },
    { name: 'my-tool-cli',     version: '2.0.0', dev: true },
  ],
  docUrl: 'https://docs.meteor.com/about/my-tool#auto-install-deps',
});
```

Do not gate the call on `hasMeteorAppConfigAutoInstallDeps()`. The engine owns
that decision, decides whether to install or warn, prints the correct log, and
dedups within the process. See `packages/rspack/lib/dependencies.js` for a
reference integration.

Descriptors may set `requireDeclaredSection: true` to require the dependency in
the section selected by `dev`, and `requireInstalled: true` to check the installed
version against both the app's declared range and the tool's requirement. A packed
checkout dependency can satisfy both even if the range starts at an older release.
Installed packages may be hoisted to a parent
workspace's `node_modules`. These checks let native tools preserve runtime
dependency placement and detect missing binaries without maintaining a second
installer.

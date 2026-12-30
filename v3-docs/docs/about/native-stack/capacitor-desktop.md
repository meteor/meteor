---
outline:
  level: [2, 3]
---

# Capacitor (desktop)

The `capacitor` Atmosphere package can run your Meteor client in an Electron window. The client loads local files and connects to your Meteor server over DDP. You can share the same app and `capacitor.config.js` with [Android and iOS](./capacitor-mobile.md).

:::warning Experimental
This preview requires a desktop-enabled Meteor checkout and its npm packages. Bundled development, packaging and Hot Code Push have been tested on macOS with Apple silicon. Windows and Linux have not been verified with this stack.
:::

## Prepare the app

Use Node.js 24 or later and npm. You don't need a mobile SDK. From the Meteor source checkout, initialize the tool and put its `meteor` executable first on your path:

```bash
git submodule update --init --recursive
./meteor --help
export METEOR_CHECKOUT="$PWD"
export PATH="$METEOR_CHECKOUT:$PATH"
```

In the app directory, add `capacitor` if needed. Install the checkout builds of `@meteorjs/capacitor` and, for Rspack apps, `@meteorjs/rspack`. If the app already declares both packages, as the examples do, use `--no-save` as shown. For a new app, use `--save-dev` in a disposable copy so Meteor can find the declarations.

```bash
meteor add capacitor
packs="$(mktemp -d)"
meteor npm pack --pack-destination "$packs" \
  "$METEOR_CHECKOUT/npm-packages/meteor-capacitor" \
  "$METEOR_CHECKOUT/npm-packages/meteor-rspack"
meteor npm install --no-save "$packs"/*.tgz
```

Keep temporary `file:` paths out of shared manifests and lockfiles. Repeat the `--no-save` install after a clean npm install.

For this preview, use the Electron checkout builds of `@meteorjs/capacitor@0.2.0-alpha.3` and `@meteorjs/rspack@3.1.0-beta.3`. The desktop build connects the live reload WebSocket through the Electron window's origin. The mobile preview lacks that support.

## Run a desktop window

```bash
meteor add-platform electron
meteor run electron
```

Meteor creates `electron/` using [Capawesome's Electron adapter](https://github.com/capawesome-team/capacitor-electron), syncs the client and launches the window. `capacitor:electron` is an alias for `electron`. The default run uses bundled files and supports Hot Code Push (HCP).

For React Fast Refresh with Rspack, stop the bundled run and load the development server directly:

```bash
METEOR_CAPACITOR_MODE=livereload meteor run electron
```

Use bundled mode to test HCP. To use a Capacitor plugin, install it with npm and rerun `meteor run electron` to sync it. Check for an Electron implementation or provide a web fallback. For example, a desktop client can use a file picker when the phone camera plugin is unavailable.

## Build and deploy

```bash
meteor build ../dist --platforms=electron --server=https://app.example.org
```

Distribute the ZIP from `../dist/electron/` and deploy the Meteor server bundle separately at the URL you supplied. Use HTTPS, or HTTP on loopback for local testing. Leave `server.url` unset in the packaged Capacitor configuration. Include `web.browser` in `--platforms=electron,web.browser` to serve a browser client too. Without a platform filter, Meteor builds all configured platforms.

If you use `Meteor.settings.public`, pass `--settings settings.json` to `meteor run` or `--mobile-settings settings.json` to `meteor build`. Only the `public` section enters the client. Use the same public settings on the deployed server so the first connection doesn't trigger an unnecessary update.

For a web update, build and deploy just the backend from the same app:

```bash
meteor build ../server --platforms=electron --server-only
```

Keep `.meteor/.id`, `meteor.electron`, `capacitor.config.js` (or your chosen config file) and the tracked `electron/` project with the backend source. Include both lockfiles and `electron/meteor-native-dependencies.json`. Meteor uses these inputs to identify the app and check native compatibility. The backend serves the `web.cordova` client without packaging Electron.

### What can change through HCP?

Meteor downloads compatible web assets, waits for reload migration and switches the window to the new files. A successful startup confirms the update for subsequent launches. If startup fails, the desktop runtime restores the last working bundle. A confirmed client can reopen offline; live data still needs the server.

For changes to Electron, the main process or native plugins, run the desktop command again to refresh the dependency snapshot and distribute a new binary. Increment `meteor.electron` for native changes outside the tracked inputs, such as a custom preload. Your app owns signing, notarization and binary distribution.

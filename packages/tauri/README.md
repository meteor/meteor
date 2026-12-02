# Meteor desktop with Tauri

The `tauri` Atmosphere package adds desktop targets to the Meteor CLI. The desktop window loads a Meteor web program from local assets, connects to the configured Meteor backend over DDP and can install a compatible web program through Meteor Hot Code Push (HCP).

| Target | Default artifact | Local validation |
| --- | --- | --- |
| `tauri-macos` | `.app` | Intel macOS, development and release |
| `tauri-windows` | NSIS installer | CLI registration on macOS only |
| `tauri-linux` | Debian package | CLI registration on macOS only |

Run and package each target on its native OS. The commands below use macOS. This first version covers desktop. Code signing, notarization and native application updates belong to the application's distribution process. [Tauri distribution guide](https://v2.tauri.app/distribute/)

## Prepare the checkout and example

Use the Meteor checkout containing this package. Install Git and the native tools for the target host. On macOS install Xcode with its command line tools and Rust stable with Cargo. Windows requires the MSVC toolchain and WebView2. Linux requires WebKitGTK and the system build libraries for the distribution. [Tauri native prerequisites](https://v2.tauri.app/start/prerequisites/)

From the root of this Meteor checkout, run the following in a POSIX shell. Keep the same shell for the subsequent commands or export these paths again.

```sh
export METEOR_CHECKOUT="$PWD"
export METEOR_BIN="$METEOR_CHECKOUT/meteor"
git submodule update --init --recursive
"$METEOR_BIN" --help
rustc --version
cargo --version
export DESKTOP_LAB="$(mktemp -d)"
cd "$DESKTOP_LAB"
git clone --branch feat/tauri-meteor-integration https://github.com/wreiske/meteor-tauri.git contributor
git -C contributor checkout --detach b2d706fdba45198a65d410c8fa13d28e4db0587b
cp -R contributor/examples/tauri-smoke app
cd app
awk '$0 != "tauri-macos"' .meteor/platforms > .meteor/platforms.tmp
mv .meteor/platforms.tmp .meteor/platforms
"$METEOR_BIN" npm ci
"$METEOR_BIN" add tauri
"$METEOR_BIN" npm pack --silent --pack-destination "$DESKTOP_LAB" "$METEOR_CHECKOUT/npm-packages/meteor-tauri"
"$METEOR_BIN" npm install --save-dev "$DESKTOP_LAB"/meteorjs-tauri-*.tgz @tauri-apps/cli@2.13.0
"$METEOR_BIN" add-platform tauri-macos
"$METEOR_BIN" list-platforms
```

The example is William Reiske's original smoke app. It displays the client version, native runtime flag, DDP status and a published counter that changes every second. The first platform edit above lets the example exercise a fresh add. For an existing Meteor app, start with `meteor add tauri` in the app root. The local tarball supplies the unpublished npm companion, including its Rust crate. The tool extension can install missing npm dependencies from the app's package manager when they are available there.

Adding the first desktop target creates `src-tauri/`. Commit this directory, its Cargo lockfile after the first native build, and the app's npm package and lock files. Subsequent commands preserve these files. If the application already has a Tauri project, integrate the scaffold's Rust plugin registration, bundled resources and loopback capability into the existing project. Keep `.meteor/.id` under version control so the desktop app and server share the same application identity.

## Develop

```sh
"$METEOR_BIN" run tauri-macos --port 3217
```

The first build downloads and compiles Rust dependencies. The window should show `v1`, `Tauri (native)`, a connected DDP client and an increasing counter. Editing the client makes Meteor rebuild its web program. The native window uses the bundled-asset HCP path. Ordinary web development can use `meteor run`. The desktop provider uses neither the direct-server live reload mode nor module-level HMR as its update mechanism. Quit the development run before opening another instance of this app. Each app uses a stable, app-specific loopback port to preserve its webview origin and local storage.

The Isobuild and Rspack paths both consume the completed `web.cordova` program. To try the Rspack path in a copy of the example, install the matching companion from this same checkout before running the native command.

```sh
"$METEOR_BIN" npm pack --silent --pack-destination "$DESKTOP_LAB" "$METEOR_CHECKOUT/npm-packages/meteor-rspack"
"$METEOR_BIN" npm install --save-dev "$DESKTOP_LAB"/meteorjs-rspack-*.tgz
"$METEOR_BIN" add rspack
"$METEOR_BIN" run tauri-macos --port 3217
```

## Package, launch and verify Hot Code Push

From the Isobuild example app, build v1 and start its backend in production mode. Using the local backend allows testing the actual release binary on the same machine. Use the deployment's HTTPS URL when distributing an application.

```sh
"$METEOR_BIN" build "$DESKTOP_LAB/release" --directory --platforms=tauri-macos --server=http://127.0.0.1:3217
"$METEOR_BIN" run --production --exclude-archs web.browser.legacy --port 3217
```

In a second terminal, set `DESKTOP_LAB` to the same directory. Open the release app and change the served example from v1 to v2.

```sh
open "$DESKTOP_LAB"/release/tauri-macos/macos/*.app
curl -fsS http://127.0.0.1:3217/__tauri/manifest.json > "$DESKTOP_LAB/v1-manifest.json"
cd "$DESKTOP_LAB/app"
node -e 'const fs = require("node:fs"); const file = "client/main.js"; const text = fs.readFileSync(file, "utf8"); fs.writeFileSync(file, text.replace(/const APP_VERSION = .v1./, "const APP_VERSION = " + JSON.stringify("v2")));'
```

Leave the same release app open. After the server rebuilds, the window should display v2 and the counter should resume. Quit the app, stop the backend and reopen the same release artifact. It should still show v2, now disconnected. Restart the backend to resume the subscription. To exercise native compatibility, create a settings file with `{"public":{"tauriNativeVersion":"2"}}` and restart the backend with `--settings /absolute/path/to/settings.json`. The v1-native app should keep its confirmed web program while DDP continues to work.

A deployable backend can also be built without installing Rust, a Tauri CLI or the npm companion on the build host. Keep `tauri` in `.meteor/packages` and the target in `.meteor/platforms`. The following commands start a local backend with MongoDB already listening on port 27017.

```sh
"$METEOR_BIN" build "$DESKTOP_LAB/backend" --server-only --directory
(cd "$DESKTOP_LAB/backend/bundle/programs/server" && "$METEOR_BIN" npm install)
cd "$DESKTOP_LAB/backend/bundle"
PORT=3217 ROOT_URL=http://127.0.0.1:3217 MONGO_URL=mongodb://127.0.0.1:27017/desktop \
  "$METEOR_CHECKOUT/dev_bundle/bin/node" main.js
```

## Configuration and update compatibility

Edit `src-tauri/tauri.conf.json` or the host-specific `src-tauri/tauri.<os>.conf.json`. An optional `tauri.config.cjs` in the Meteor app root can compose the resulting configuration per command, build mode or platform. Nested objects merge and arrays replace the inherited array. This example sets the product name for every target and requests the application bundle on macOS.

```js
const { defineConfig } = require('@meteorjs/tauri');

module.exports = defineConfig(({ platform }) => ({
  productName: 'Meteor Desktop Smoke',
  ...(platform === 'tauri-macos' && { bundle: { targets: ['app'] } }),
}));
```

Keep the main window's loopback URL and native capability origin aligned, and retain the generated resource mapping. The local address serves client files only. The backend URL comes from `--server` for packaging or `--mobile-server` for development. `MOBILE_ROOT_URL` and `ROOT_URL` are fallbacks. `MOBILE_DDP_URL` or `DDP_DEFAULT_CONNECTION_URL` can override the DDP endpoint at build time. Keep `METEOR_NATIVE_MODE` and `METEOR_CAPACITOR_MODE` unset for bundled desktop development. Applications can use `Meteor.isTauri` for desktop-specific runtime behavior. The shared native web architecture also sets `Meteor.isCordova`. Cordova plugins that expect a Cordova device API need their own Tauri equivalent.

Meteor's autoupdate publication announces a new web program. The native adapter requests `/__tauri/manifest.json`, compares the app ID and native compatibility version, downloads the listed files from Meteor's `/__cordova/` endpoint and checks each file's SHA-256 digest. Only a complete bundle becomes available to Meteor's reload migration. Successful Meteor startup confirms the new version on disk. A temporary endpoint outage leaves the current version active while the bridge retries. If a trial fails before acknowledging startup, the next cold launch restores the last confirmed or embedded version and skips the failed version. Repairing the client requires publishing a new web version.

Rebuild and redistribute the native artifact for changes to Rust code, native plugins, permissions, window configuration, icons, baked-in backend endpoints or the native bridge. Set `public.tauriNativeVersion` to a new value when the web app depends on a changed native interface. Use the same public settings for `meteor build --mobile-settings settings.json` and for the backend (`meteor run --settings settings.json` or the deployment's `METEOR_SETTINGS`). The default value is `"1"`. Compatibility is an application-maintained contract. HCP covers compatible HTML, JavaScript, CSS and assets.

The Meteor tool selects the registered target and supplies completed build output. The Atmosphere package owns desktop command behavior, bootstrap generation and the update manifest. The npm companion supplies config composition, the native scaffold and William Reiske's adapted Rust plugin. The plugin serves the local webview and owns update validation, activation and recovery. No Meteor backend is bundled in the desktop app. [Original Meteor contribution](https://github.com/meteor/meteor/pull/14441) · [Native companion contribution](https://github.com/wreiske/meteor-tauri/pull/1) · [Capacitor architectural baseline](https://github.com/meteor/meteor/pull/14633)

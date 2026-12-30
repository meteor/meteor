# Meteor desktop and mobile with Tauri

The `tauri` Atmosphere package adds desktop and mobile targets to the Meteor CLI. Each webview loads a Meteor web program from local assets, connects to the configured Meteor backend over DDP and can install a compatible web program through Meteor Hot Code Push (HCP).

| Target | Default artifact | Local validation |
| --- | --- | --- |
| `tauri-macos` | `.app` | Intel macOS, development and release |
| `tauri-windows` | NSIS installer | CLI registration on macOS only |
| `tauri-linux` | Debian package | Debian 13 x86_64, installed release under Xvfb |
| `tauri-android` | AAB, or APK with `--debug` | Android 14 x86_64 emulator, development, debug and locally signed optimized APK; AAB built |
| `tauri-ios` | IPA, or `.app` for simulator targets | iOS 26.2 Intel simulator, development, debug and optimized `.app` |

Run and package desktop targets on their native OS. iOS requires macOS. Code signing, notarization and native application updates belong to the application's distribution process. [Tauri distribution guide](https://v2.tauri.app/distribute/)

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
mkdir app
git -C "$METEOR_CHECKOUT" archive b2d706fdba45198a65d410c8fa13d28e4db0587b:examples/tauri-smoke | tar -xf - -C app
cd app
awk '$0 != "tauri-macos"' .meteor/platforms > .meteor/platforms.tmp
mv .meteor/platforms.tmp .meteor/platforms
"$METEOR_BIN" npm ci
"$METEOR_BIN" add tauri
"$METEOR_BIN" npm pack --silent --pack-destination "$DESKTOP_LAB" "$METEOR_CHECKOUT/npm-packages/meteor-tauri"
"$METEOR_BIN" npm install --save-dev "$DESKTOP_LAB"/meteorjs-tauri-*.tgz
"$METEOR_BIN" add-platform tauri-macos
"$METEOR_BIN" list-platforms
```

The example comes directly from William Reiske's native companion commit preserved in this checkout. It displays the client version, native runtime flag, DDP status and a published counter that changes every second. The first platform edit above lets the example exercise a fresh add. For an existing Meteor app, start with `meteor add tauri` in the app root. The local tarball supplies the unpublished npm companion, including its Rust crate. The first desktop add installs the Tauri CLI through the app's package manager. If the app sets `meteor.autoInstallDeps` to `false`, install `@tauri-apps/cli@2.13.0` alongside the tarball.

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

## Android and iOS

Follow [Tauri's platform prerequisites](https://v2.tauri.app/start/prerequisites/) and install the relevant Rust targets before adding the platform. For Android, set `JAVA_HOME`, `ANDROID_HOME` and `NDK_HOME`. For iOS, install Xcode, XcodeGen, CocoaPods and the iOS device tools. Check the app identifier before generating the native projects. From the prepared app directory, select **one** run at a time:

```sh
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
"$METEOR_BIN" add-platform tauri-android
"$METEOR_BIN" run tauri-android --port 3217 --mobile-server=http://10.0.2.2:3217
```

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
"$METEOR_BIN" add-platform tauri-ios
METEOR_TAURI_IOS_DEVICE="iPhone 17" "$METEOR_BIN" run tauri-ios --port 3217
```

`METEOR_TAURI_ANDROID_DEVICE` and `METEOR_TAURI_IOS_DEVICE` pass device names to the Tauri CLI. The default development hosts are `10.0.2.2` (Android emulator) and `127.0.0.1` (iOS simulator). Pass a reachable `--mobile-server` on hardware.

The generated Gradle and Xcode projects live in `src-tauri/gen/android/` and `src-tauri/gen/apple/`. Older scaffolds may ignore all of `gen/`; track these projects when customizing them. The plain `android` and `ios` targets stay available for Capacitor or the Cordova fallback. The mobile app embeds the initial program through Tauri's asset table; the desktop app reads its resource directory. Both use the same local server and update protocol. Keep the loopback permission in the Android release network policy if you customize the manifest.

Stop development before building. For a debug APK and unsigned Intel simulator app:

```sh
METEOR_TAURI_ANDROID_TARGET=x86_64 "$METEOR_BIN" build ../android-out --directory --debug --platforms=tauri-android --server=http://10.0.2.2:3217
METEOR_TAURI_IOS_TARGET=x86_64 "$METEOR_BIN" build ../ios-out --directory --debug --platforms=tauri-ios --server=http://127.0.0.1:3217
```

Use `aarch64-sim` on Apple Silicon. For device distribution remove the simulator overrides and `--debug`, configure signing and use an HTTPS backend. Android accepts `--packageType=apk` or `--packageType=bundle`. Find the artifacts in `tauri-android/` or `tauri-ios/` inside the chosen output directory.

## Package, launch and verify Hot Code Push

From the Isobuild example app, build v1 and start its backend in production mode. Using the local backend allows testing the actual release binary on the same machine. Use the deployment's HTTPS URL when distributing an application.

```sh
"$METEOR_BIN" build "$DESKTOP_LAB/release" --directory --platforms=tauri-macos --server=http://127.0.0.1:3217
"$METEOR_BIN" run --production --exclude-archs web.browser.legacy --port 3217
```

The explicit exclusion keeps `web.cordova` in this backend-only run. With the baseline's default `modern.webArchOnly` optimization, a plain `meteor run` can omit the native program. A production `--server-only` build includes the configured desktop program automatically.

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

## Other desktop hosts

On Debian, install Rust stable and the Tauri build prerequisites, including `build-essential`, `pkg-config`, `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `libssl-dev`, `libxdo-dev`, `librsvg2-dev` and `patchelf`. Use the same checkout and npm tarball setup, substituting `tauri-linux` for the first add-platform command. Run the native commands from the app root.

```sh
"$METEOR_BIN" run tauri-linux --port 3217
# Stop the development run before packaging.
"$METEOR_BIN" build "$DESKTOP_LAB/release" --directory --platforms=tauri-linux --server=http://127.0.0.1:3217
sudo apt install "$DESKTOP_LAB"/release/tauri-linux/deb/*.deb
```

The generated `tauri.linux.conf.json` gives the installed executable the app's initial bundle identifier. Existing native projects can set `mainBinaryName` to their chosen system-wide command. Open the installed application from the desktop menu while its backend is running. The update checks above use the same backend and manifest endpoints on each host.

On Windows, install the Tauri MSVC and WebView2 prerequisites and put 7-Zip's `7z.exe` on PATH for the Meteor source launcher. The following PowerShell commands start in an existing Meteor app, with `METEOR_CHECKOUT` pointing to the local integration checkout. Windows native packaging and runtime verification require a Windows host.

```powershell
$meteor = Join-Path $env:METEOR_CHECKOUT 'meteor.bat'
& $meteor add tauri
$tarball = & $meteor npm pack --silent --pack-destination $env:TEMP (Join-Path $env:METEOR_CHECKOUT 'npm-packages/meteor-tauri')
& $meteor npm install --save-dev (Join-Path $env:TEMP $tarball)
& $meteor add-platform tauri-windows
& $meteor run tauri-windows --port 3217
# Stop the development run before packaging.
& $meteor build ../release --directory --platforms=tauri-windows --server=http://127.0.0.1:3217
Get-ChildItem ../release/tauri-windows/nsis/*.exe | Select-Object -First 1 | ForEach-Object { Start-Process $_.FullName -Wait }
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

Keep the main window's loopback URL and native capability origin aligned, and retain the generated resource mapping. The local address serves client files only. The backend URL comes from `--server` for packaging or `--mobile-server` for development. `MOBILE_ROOT_URL` and `ROOT_URL` are fallbacks. `MOBILE_DDP_URL` or `DDP_DEFAULT_CONNECTION_URL` can override the DDP endpoint at build time. Keep `METEOR_NATIVE_MODE` and `METEOR_CAPACITOR_MODE` unset for bundled Tauri development. Check `Meteor.isTauri` before calling Tauri and `Meteor.tauriPlatform` (`macos`, `linux`, `windows`, `android` or `ios`) before using platform-specific APIs. The shared native web architecture also sets `Meteor.isCordova`. Cordova plugins that expect a Cordova device API need their own Tauri equivalent.

Meteor's autoupdate publication announces a new web program. The native adapter requests `/__tauri/manifest.json`, compares the app ID and native compatibility version, downloads the listed files from Meteor's `/__cordova/` endpoint and checks each file's SHA-256 digest. Only a complete bundle becomes available to Meteor's reload migration. Successful Meteor startup confirms the new version on disk. A temporary endpoint outage leaves the current version active while the bridge retries. If a trial fails before acknowledging startup, the next cold launch restores the last confirmed or embedded version and skips the failed version. Repairing the client requires publishing a new web version.

Rebuild and redistribute the native artifact for changes to Rust code, native plugins, permissions, window configuration, icons, baked-in backend endpoints or the native bridge. Set `public.tauriNativeVersion` to a new value when the web app depends on a changed native interface. Use the same public settings for `meteor build --mobile-settings settings.json` and for the backend (`meteor run --settings settings.json` or the deployment's `METEOR_SETTINGS`). The default value is `"1"`. Compatibility is an application-maintained contract. HCP covers compatible HTML, JavaScript, CSS and assets.

The Meteor tool selects the registered target and supplies completed build output. The Atmosphere package owns Tauri command behavior, bootstrap generation and the update manifest. The npm companion supplies config composition, the native scaffold and William Reiske's adapted Rust plugin. The plugin serves the local webview and owns update validation, activation and recovery. No Meteor backend is bundled in the native app. [Original Meteor contribution](https://github.com/meteor/meteor/pull/14441) · [Native companion contribution](https://github.com/wreiske/meteor-tauri/pull/1) · [Capacitor architectural baseline](https://github.com/meteor/meteor/pull/14633)

## Focused checks

Run these from the Meteor checkout. The Unit Tests workflow covers target selection. The Tauri companion workflow runs the Node and Rust tests, including update validation and recovery against a local HTTP server.

```sh
./meteor npm --prefix tools/unit-tests ci
./meteor npm --prefix tools/unit-tests test -- --runInBand capacitor tool-extensions hmr-native-reload native-targets tauri-targets
./meteor npm --prefix npm-packages/meteor-tauri test
cargo test --locked --manifest-path npm-packages/meteor-tauri/native/Cargo.toml
packages/test-in-console/run.sh webapp-hashing
```

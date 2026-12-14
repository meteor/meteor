---
outline:
  level: [2, 3]
---

# Tauri (desktop and mobile)

[Tauri](https://v2.tauri.app/) opens your Meteor client in the operating system's webview. The app loads its initial web bundle from local assets and connects to your Meteor server over DDP. You deploy the server separately.

Use Tauri on its own or install [Capacitor](./capacitor-mobile.md) alongside it. `meteor run tauri-ios` and `meteor run tauri-android` always select Tauri. With both packages installed, `meteor run ios` and `meteor run android` select Capacitor. Each provider manages its own projects.

:::warning
This integration is experimental. Use a Meteor checkout containing the `tauri` package and its matching npm companion. Packaged apps have been tested on Intel macOS, Debian x86_64, an Android 14 emulator and an iOS 26.2 simulator. Physical devices, signed distribution and Windows packaging and WebView2 startup still need verification.
:::

## Requirements

Install Rust stable with Cargo and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your host. Build desktop targets on their own OS.

| Target | Host tools | Default output |
| --- | --- | --- |
| `tauri-macos` | Xcode and command line tools | `.app` |
| `tauri-linux` | WebKitGTK 4.1 and distribution build tools | `.deb` |
| `tauri-windows` | MSVC build tools, WebView2 and 7-Zip for the Meteor checkout | NSIS installer |
| `tauri-android` | JDK, Android SDK, platform tools and NDK | `.aab` (debug: `.apk`) |
| `tauri-ios` | macOS, Xcode, XcodeGen, CocoaPods and iOS tooling | device `.ipa` or simulator `.app` |

## Quick start

Start in the root of the Meteor checkout containing `packages/tauri`. These commands use a POSIX shell.

```sh
git submodule update --init --recursive
./meteor --help
export METEOR_CHECKOUT="$PWD"
export METEOR_BIN="$METEOR_CHECKOUT/meteor"
export METEOR_NPM_DIR="$(mktemp -d)"
```

Run the following commands from your **app root**. Use the checkout's executable throughout. The local tarball supplies the unpublished `@meteorjs/tauri` package.

```sh
cd /absolute/path/to/my-app
"$METEOR_BIN" add tauri
"$METEOR_BIN" npm pack --silent --pack-destination "$METEOR_NPM_DIR" \
  "$METEOR_CHECKOUT/npm-packages/meteor-tauri"
"$METEOR_BIN" npm install --save-dev "$METEOR_NPM_DIR"/meteorjs-tauri-*.tgz
```

For Rspack apps, repeat the pack and install steps with `npm-packages/meteor-rspack` and `meteorjs-rspack-*.tgz` from the same checkout. Repack after changing either package. Keep temporary `file:` paths out of shared dependency files.

The `tauri` Atmosphere package registers the targets and passes Meteor's completed web bundle to Tauri. `@meteorjs/tauri` supplies configuration defaults, the project template and the Rust plugin. The first platform setup installs the Tauri CLI in your app. With `meteor.autoInstallDeps` set to `false`, install `@tauri-apps/cli@2.13.0` as a dev dependency first.

Add your host platform once, then run it:

```sh
"$METEOR_BIN" add-platform tauri-macos
"$METEOR_BIN" run tauri-macos
```

For a small example with a reactive counter, follow `packages/tauri/README.md` in the checkout. It includes setup for the [original smoke app](https://github.com/wreiske/meteor-tauri/tree/b2d706fdba45198a65d410c8fa13d28e4db0587b/examples/tauri-smoke) and PowerShell commands for Windows.

## Development

The first run compiles the Rust project. Check that the window connects to your server and displays reactive data. Edit a client component to try Hot Code Push (HCP). The window loads bundled assets even in development. Leave `METEOR_NATIVE_MODE` and `METEOR_CAPACITOR_MODE` unset. Use `--mobile-server` to select a different development backend, or run `"$METEOR_BIN" run` without a target for the regular browser workflow.

Use `Meteor.isTauri` to identify a Tauri app. `Meteor.tauriPlatform` reports `android`, `ios`, `macos`, `linux` or `windows` in that webview and is `undefined` elsewhere:

```js
import { Meteor } from 'meteor/meteor';

if (Meteor.isTauri) {
  document.title = `Orders on ${Meteor.tauriPlatform}`;
}
```

Tauri and Capacitor both reuse the `web.cordova` client program, so `Meteor.isCordova` is true in both shells. Check `Meteor.isTauri` or `Meteor.isCapacitor` before calling the corresponding native API. Add native capabilities to the Tauri project and grant the [permissions](https://v2.tauri.app/security/capabilities/) your window needs.

### Mobile development

Follow [Tauri's mobile prerequisites](https://v2.tauri.app/start/prerequisites/) before adding the platform. Install the Rust targets yourself; Meteor uses `init --skip-targets-install`. For Android, set `JAVA_HOME`, `ANDROID_HOME` and `NDK_HOME` and put `adb` on `PATH`. Start an Android emulator or boot an iOS simulator, then run one of these sequences:

```sh
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
"$METEOR_BIN" add-platform tauri-android
"$METEOR_BIN" run tauri-android --port 3217
```

```sh
# On macOS
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
"$METEOR_BIN" add-platform tauri-ios
"$METEOR_BIN" run tauri-ios --port 3217
```

Set `METEOR_TAURI_ANDROID_DEVICE` or `METEOR_TAURI_IOS_DEVICE` to a device name recognized by the Tauri CLI when more than one device is available. The Android emulator reaches the development server at `http://10.0.2.2:3217`; the iOS simulator uses `http://127.0.0.1:3217`. On hardware, pass a reachable backend such as `--mobile-server=https://dev.example.com`. Select one Tauri target per run.

The first setup generates Gradle files under `src-tauri/gen/android/` or an Xcode project under `src-tauri/gen/apple/`. Choose a stable reverse-domain identifier before setup. Commit native customizations and check that older scaffold `.gitignore` files don't exclude `gen/` entirely. Removing a platform leaves these files intact.

Both mobile shells embed the initial program in Tauri's asset table. Keep the generated `frontendDist`, loopback URL and corresponding IPC grant together. The Android release manifest allows cleartext requests to `127.0.0.1` for the local webview. If your app already has a release manifest, integrate that exception into your network policy. Use HTTPS for the backend.

### Run alongside Capacitor

On macOS, if you've set up both `tauri-macos` and `ios` in the same project, you can run a desktop window and an iOS simulator against one Meteor server. Start the simulator and replace `SIMULATOR_UDID` with its ID from `xcrun simctl list devices booted`:

```sh
METEOR_CAPACITOR_MODE=bundled METEOR_CAPACITOR_TARGET=SIMULATOR_UDID \
  "$METEOR_BIN" run tauri-macos ios --port 3419 --mobile-server=http://127.0.0.1:3419
```

Tauri opens the desktop window and Capacitor launches the iOS app. Try changing a shared record in one and watching the other update. The loopback URL works for the iOS simulator on this Mac. A physical phone needs a server address it can reach.

### Configure the project

The app owns `src-tauri/`. Commit the generated native sources, configuration and Cargo lockfile, and keep `.meteor/.id` consistent across client and server builds. Removing a platform leaves `src-tauri/` in place. `METEOR_LOCAL_DIR` redirects Meteor staging and the desktop Cargo cache. Mobile builds share their generated native projects, so use separate app copies for simultaneous native builds.

If you already have a Tauri project, integrate the Meteor Rust plugin and resource mapping manually. Preserve the main window's loopback URL and matching capability. Quit the running app before starting another copy on that port.

Set the app identity and window options in `src-tauri/tauri.conf.json`. For per-command overrides, add `tauri.config.cjs` at the app root. `defineConfig` merges objects over the base and host configuration and replaces arrays.

```js
const { defineConfig } = require('@meteorjs/tauri');

module.exports = defineConfig(({ command }) => ({
  productName: command === 'run' ? 'Orders Dev' : 'Orders',
}));
```

The callback also receives `platform`, `buildMode` and `defaults`.

## Production

Build the native app with the HTTPS URL of the deployed Meteor backend. Build the backend with the same app ID and native platform in `.meteor/platforms`:

```sh
"$METEOR_BIN" build ../desktop --platforms=tauri-macos --server=https://orders.example.com
"$METEOR_BIN" build ../backend --server-only
```

The first command writes the macOS app under `../desktop/tauri-macos/macos/`. The second creates a [server bundle](../../cli/index.md#meteorbuild) with the browser and native web programs, without running Tauri. Deploy that bundle to `https://orders.example.com` in this example. Follow the [Tauri distribution guide](https://v2.tauri.app/distribute/) for signing and distribution.

For mobile builds, select the platform explicitly:

```sh
"$METEOR_BIN" build ../android-out --platforms=tauri-android --server=https://orders.example.com
"$METEOR_BIN" build ../ios-out --platforms=tauri-ios --server=https://orders.example.com
```

Android writes an app bundle to `tauri-android/`. Use `--packageType=apk` for an APK. `--debug` defaults to an APK. Set `METEOR_TAURI_ANDROID_TARGET=x86_64` for an Intel emulator build. Configure a signing team for device iOS builds. For an unsigned simulator `.app` under `tauri-ios/`, set `METEOR_TAURI_IOS_TARGET=x86_64` on Intel or `aarch64-sim` on Apple Silicon.

### Hot Code Push

With the packaged app open, change a visible client label and redeploy the backend. The window should show the new label and resume its subscriptions. Restart the app offline to check that the updated client loads from disk. Live data still needs a connection.

To try this locally, build with `--server=http://127.0.0.1:3217` on desktop or the iOS simulator. For the Android emulator use `--debug --server=http://10.0.2.2:3217`. Start the backend with `"$METEOR_BIN" run --production --port 3217 --exclude-archs web.browser.legacy`. The explicit exclusion keeps the native program available for updates. Check `http://127.0.0.1:3217/__tauri/manifest.json` if the window does not update.

Meteor announces the update over DDP. The native plugin checks the app ID, native compatibility version and asset digests. Meteor startup confirms the new bundle. If startup fails before confirmation, the next launch restores the last confirmed or embedded bundle.

Rebuild and redistribute the native app for Rust, plugin, permission, window or backend URL changes. When the web client needs a new native interface, change `public.tauriNativeVersion` (default `"1"`) in your settings. Pass the same public settings to `build --mobile-settings settings.json` and the deployed server's `METEOR_SETTINGS`. Older native apps will skip that incompatible web update.

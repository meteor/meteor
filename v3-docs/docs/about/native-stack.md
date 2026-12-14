---
outline:
  level: [2, 3]
---

# Native Stack

**Meteor's native stack** lets you run a Meteor web application in a native mobile or desktop shell. Meteor builds the web client and connects it to your server over DDP.

:::warning
The Capacitor and Tauri integrations are experimental. Commands, native project setup, Hot Code Push behavior, and supported package versions can change before release.
:::

**The native stack includes:**

1. **[Capacitor (mobile)](./native-stack/capacitor-mobile.md).** Capacitor wraps your Meteor web bundle in native iOS and Android projects. Meteor prepares a native web bundle, syncs it into Capacitor, and keeps Hot Code Push available through a native runtime.

2. **[Tauri (desktop and mobile)](./native-stack/tauri.md).** Tauri packages a Meteor client for macOS, Linux, Windows, Android or iOS. The Rust runtime serves local assets and installs compatible web updates through Hot Code Push.

3. **[Cordova (Legacy mobile)](./cordova.md).** Cordova remains documented for existing apps that already use Meteor's legacy mobile integration.

## Quick start

For mobile apps, install the Android or iOS tooling described in [Native Pre-Installation](./native-stack/pre-installation.md).

### Capacitor (mobile)

Add this Atmosphere package to your app:

``` bash
meteor add capacitor
```

Then add and run a native platform:

``` bash
# Android
meteor add-platform android
meteor run android

# iOS (macOS only)
meteor add-platform ios
meteor run ios
```

The Capacitor integration creates a `capacitor.config.js` file when needed, installs the required Capacitor npm dependencies when automatic npm installation is enabled, transforms Meteor's native web bundle into a Capacitor `webDir`, and runs `cap sync`.

By default, `meteor run android` and `meteor run ios` use bundled mode with Meteor Hot Code Push enabled. The app starts from local assets and can receive updated web assets from the Meteor server.

> See the [**"Capacitor (mobile)"** section](./native-stack/capacitor-mobile.md) for requirements, configuration, run modes, HCP behavior, and production build notes.

For an existing Cordova app, follow [Migrate from Cordova](./native-stack/capacitor-mobile.md#migrate-from-cordova) to review plugins, translate mobile configuration and validate the native transition.

### Tauri (desktop and mobile)

Start with the [Tauri checkout setup](./native-stack/tauri.md#quick-start). Install the local npm package, then add and run `tauri-macos`, `tauri-linux`, `tauri-windows`, `tauri-android` or `tauri-ios`. Tauri and Capacitor can be installed together. The unprefixed `android` and `ios` targets still use Capacitor when installed, otherwise Cordova.

### Cordova (Legacy mobile)

Use the legacy Cordova section when you maintain an existing Cordova app or need historical Cordova mobile setup details.

> See the [**"Cordova (Legacy mobile)"** section](./cordova.md) for legacy setup, development, HCP, and production build notes.

## Learn more

📄 [Hot Code Push on mobile](/troubleshooting/hot-code-push) — Troubleshooting guide for Meteor's mobile update flow.

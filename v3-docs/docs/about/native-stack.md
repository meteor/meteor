---
outline:
  level: [2, 3]
---

# Native Stack

**Meteor's native stack** lets you run the same web application on mobile and desktop while keeping Meteor's build, reload, and deployment model.

:::warning
Capacitor integration is experimental and under active development. Its commands, configuration, native project setup, Hot Code Push behavior, and supported package versions can change before stable release. Evaluate it carefully before using it in production.
:::

**The native stack includes:**

1. **Capacitor (mobile).** Capacitor wraps your Meteor web bundle in native iOS and Android projects. Meteor prepares a native web bundle, syncs it into Capacitor, and keeps Hot Code Push available through a native runtime.

2. **[Capacitor (desktop)](./native-stack/capacitor-desktop.md).** Electron runs the Meteor client in a desktop window and connects to a separately deployed Meteor server.

3. **Cordova (Legacy mobile).** Cordova remains documented for existing apps that already use Meteor's legacy mobile integration. New native mobile work should use Capacitor.

## Quick start

### Capacitor (mobile)

Install the [tooling for your mobile platform](./native-stack/pre-installation.md), then add this Atmosphere package to your app:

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

### Capacitor (desktop)

Follow the [desktop setup](./native-stack/capacitor-desktop.md#prepare-the-app) to install the experimental checkout packages. Then run:

```bash
meteor add-platform electron
meteor run electron
```

The window starts from local files. See [Build and deploy](./native-stack/capacitor-desktop.md#build-and-deploy) to package the desktop client and serve updates from your Meteor server.

### Cordova (Legacy mobile)

Use the legacy Cordova section when you maintain an existing Cordova app or need historical Cordova mobile setup details.

> See the [**"Cordova (Legacy mobile)"** section](./cordova.md) for legacy setup, development, HCP, and production build notes.

## Learn more

📄 [Hot Code Push on mobile](/troubleshooting/hot-code-push) — Troubleshooting guide for Meteor's mobile update flow.

# capacitor

Run Meteor apps on Android, iOS, and experimentally on desktop with [CapacitorJS](https://capacitorjs.com). The package prepares Meteor's `web.cordova` output as a Capacitor `webDir`.

`meteor run android|ios` syncs the web assets and launches the app. `meteor build` runs the Capacitor CLI installed in the app and writes Android AAB/APK or iOS IPA files to the output directory.

Meteor manages Capacitor 9 by default. Set `meteor.capacitor.autoManageDeps`
to `false` in the app's `package.json` to take responsibility for an installed
stack, including versions 7 and 8. See the [setup guide](../../v3-docs/docs/about/native-stack/capacitor-mobile.md#manage-your-own-capacitor-versions).

## Electron (experimental)

Follow the [desktop setup](../../v3-docs/docs/about/native-stack/capacitor-desktop.md#prepare-the-app)
to install the checkout's npm companions. The preview has been tested on macOS
arm64. With the companions installed in the app:

```sh
meteor add-platform electron
meteor run electron
meteor build ../output --platforms=electron --server=https://app.example.org
```

`electron` is a `desktop` platform provided by `capacitor`. It uses the existing
`web.capacitor` target and `web.cordova` client architecture. Adding it does not
add Android or iOS. `meteor build` also includes Electron when it is configured
and no platform filter is given. The host-native ZIP is written to
`../output/electron/`; deploy the Meteor server separately. Use `--server-only`
to build a backend that can serve desktop updates without packaging an executable.
Use HTTPS, or HTTP on loopback for local testing.

The default run launches the bundled client and connects to the configured DDP
server. `METEOR_CAPACITOR_MODE=livereload meteor run electron` instead loads the
development server's page. For Rspack Fast Refresh in this local preview, install
the checkout's `@meteorjs/rspack` package too. It uses Meteor's same-origin `/ws`
proxy for native livereload. Neither live reload nor Fast Refresh exercises
packaged Hot Code Push.

Keep the app's `electron/` scaffold, its lockfile, `electron/meteor-native-dependencies.json`,
and `meteor.electron` in source control. Capawesome's `generated/`, `app/`,
`build/` and `vendor/` are generated. Edit the native main, desktop window
configuration and builder configuration in `electron/`; sync does not replace
those files. For an existing Capawesome scaffold, use `createMeteorElectronApp`
in your main as shown in the [companion README](../../npm-packages/meteor-capacitor/README.md#desktop-main).

The app's native compatibility marker covers its desktop main/config, scaffold
dependencies, and Electron plugin versions. Re-run a desktop command and commit the
refreshed dependency snapshot before deploying a plugin change. Increment
`meteor.electron` for ABI changes outside those inputs, such as a native addon
or a preload imported from another directory. Distribute a new binary for such
changes. Compatible renderer updates use ordinary Meteor HCP: the main process
downloads and verifies the manifest's assets, waits for Meteor to migrate before
switching, and persists the new bundle only as last-good after startup succeeds.

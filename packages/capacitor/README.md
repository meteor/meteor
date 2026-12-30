# capacitor

Run Meteor apps in native Android and iOS projects with [CapacitorJS](https://capacitorjs.com). The package prepares Meteor's `web.cordova` output as a Capacitor `webDir`.

`meteor run android|ios` syncs the web assets and launches the app. `meteor build` runs the Capacitor CLI installed in the app and writes Android AAB/APK or iOS IPA files to the output directory.

Meteor manages Capacitor 9 by default. Set `meteor.capacitor.autoManageDeps`
to `false` in the app's `package.json` to take responsibility for an installed
stack, including versions 7 and 8. See the [setup guide](../../v3-docs/docs/about/native-stack/capacitor-mobile.md#manage-your-own-capacitor-versions).

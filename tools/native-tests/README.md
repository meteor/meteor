# Native mobile smoke tests

Maestro flows verifying Meteor's Cordova mobile shell. The runner builds a
minimal Meteor app, installs it on an iOS Simulator or Android emulator, and
checks rendering, computed styles, Cordova runtime APIs and asset paths, DDP,
route reloads, and hot code push (HCP).

Sibling to `tools/e2e-tests/`. Isolated `package.json` so test dependencies never
contaminate the dev bundle's `node_modules`.

## Local usage

Prerequisites: Node 20.17.0+, Maestro CLI, Xcode (for iOS), Android SDK +
emulator (for Android). Cordova Android 15 requires Android SDK Platform 36
and Build Tools 36.0.0. Install the latter with
`sdkmanager 'build-tools;36.0.0'` if needed.
On a fresh checkout:

```sh
npm run install:native            # installs deps and checks for maestro CLI
npm run test:native:android       # alias for: npm run test:native -- --platform=android
npm run test:native:ios           # alias for: npm run test:native -- --platform=ios
```

The generic `npm run test:native -- --platform=<ios|android>` form also works; the
per-platform scripts above are just shorthands.

Each run has two phases:

1. Build and install the initial native app, then run `launch.yaml`.
2. Mutate the temporary fixture while `meteor run` stays active, wait for the
   Cordova manifest version to change, and run `hcp-updated.yaml` against the
   app after its native HCP reload.

The smoke app includes OAuth so the build installs both InAppBrowser and WebApp.
By default, it uses this checkout's `npm-packages/cordova-plugin-meteor-webapp`
to exercise plugin changes before publication.

Run `METEOR_NATIVE_USE_RELEASE_PACKAGES=true npm run test:native:android`
or use the equivalent iOS script to let Meteor resolve both plugins through
`Cordova.depends`. The test checks Cordova's registry records against the
installed versions. WebApp must also match the plugin version in the checkout.
Publish that version before updating the pin in `packages/webapp`.

On pull requests from `release-*`, both native CI jobs enable this mode
and keep the published Babel compiler in the dev bundle. Other pull requests
and nightly runs use the checkout plugin.

## Layout

| Path | Purpose |
|------|---------|
| `apps/smoke/` | Minimal Meteor app under test (committed source) |
| `flows/launch.yaml` | Initial render/runtime/style/DDP/route assertions |
| `flows/hcp-updated.yaml` | Updated render/runtime/DDP/HCP assertions |
| `scripts/run.js` | Entrypoint, wires both phases |
| `scripts/cordova-hcp.js` | Fixture mutation and manifest change helpers |
| `scripts/build-app.js` | `meteor add-platform` + `meteor build` |
| `scripts/server.js` | Starts `meteor run` and waits for ready |
| `scripts/simulator.js` | Boots iOS Simulator or Android emulator |
| `scripts/maestro.js` | Spawns Maestro and captures JUnit output |
| `scripts/check-maestro.js` | Preflight; prints install hint if Maestro missing |
| `junit/` | Per-phase JUnit reports and device logs (gitignored, uploaded as CI artifacts) |

## CI

See [native.yml](../../.github/workflows/native.yml). It runs nightly at 06:00 UTC
and when a maintainer adds the `area: mobile` label to a PR. Subsequent pushes to an already
labeled PR do not automatically rerun this workflow; check the tested commit
before treating a previous run as evidence for new changes.

## Troubleshooting

**iOS: `IOSDriverTimeoutException` / "iOS driver not ready in time".** Maestro's
iOS XCUITest driver binds an HTTP server on port **7001**, and that port is
hardcoded (no CLI flag or env override). If another process on the host already
holds `127.0.0.1:7001` the driver cannot bind (`EADDRINUSE`), and the run fails
in an opaque timeout after the app is already built and installed. Find the
occupant with `lsof -nP -iTCP:7001 -sTCP:LISTEN`, free port 7001, and re-run.

## GitHub OAuth return on iOS and Android

This opt-in Maestro flow starts in an installed Cordova app. After GitHub
returns control, the app asks the Meteor server for the GitHub username linked
to the current DDP connection. The flow checks that identity and logs out.

Use a dedicated GitHub OAuth App with a callback at
`https://<test-host>/_oauth/github`. Both devices must trust that HTTPS origin
and reach the local Meteor server through it, including WebSocket traffic.
In a temporary copy of `tools/native-tests/apps/github-oauth`, set
`METEOR_CLI` to the candidate checkout's absolute Meteor executable path,
`TEST_ORIGIN` to the HTTPS origin, and `PLATFORM` to `ios` or `android`.
Supply the OAuth settings in a private file outside the checkout:

```json
{"packages":{"service-configuration":{"github":{"clientId":"<client-id>","secret":"<client-secret>","loginStyle":"popup"}}}}
```

```sh
"$METEOR_CLI" npm install
"$METEOR_CLI" add-platform "$PLATFORM"
ROOT_URL="$TEST_ORIGIN" MOBILE_ROOT_URL="$TEST_ORIGIN" \
  "$METEOR_CLI" run "$PLATFORM" --mobile-server "$TEST_ORIGIN" --settings "$SETTINGS_FILE"
```

From the candidate checkout, with the installed device ID and expected GitHub
username, run:

```sh
maestro --device "$DEVICE_ID" test -e EXPECTED_LOGIN="$EXPECTED_LOGIN" \
  tools/native-tests/flows/github-oauth.yaml
```

Complete provider sign-in, MFA, and consent interactively. Let the popup
close itself. Repeat on the other platform. Record the candidate SHA, device
and OS, Maestro version, and outcome separately. Keep Maestro debug output,
screenshots, and OAuth callback URLs private.

The native success flow signs in twice with a logout in between. To check a
failed return, run `github-oauth-cancel.yaml` on each device and close the
popup. Repeat with consent revoked for the test identity and decline the
provider prompt. Both runs require a visible cancellation and a signed-out app.

## Simulated OAuth providers

The accounts fixture runs Facebook, GitHub, Google, Meetup, Meteor developer
accounts, Twitter and Weibo against local provider responses. Playwright
runs the same scenarios in both session storage modes. From the repository
root, run the focused accounts suite with:

```sh
cd tools/e2e-tests
npm test -- --runInBand accounts.test.js -t 'OAuth browser flows'
```

For Cordova, copy `tools/e2e-tests/apps/accounts`, including its dotfiles,
to a temporary directory. Use the checkout's absolute `meteor` executable
for these commands. On an Android emulator, run `adb reverse tcp:3360 tcp:3360`
first so the device reaches the same loopback address as the server.

```sh
"$METEOR_CLI" npm install
"$METEOR_CLI" add-platform "$PLATFORM"
ROOT_URL=http://127.0.0.1:3360 MOBILE_ROOT_URL=http://127.0.0.1:3360 \
  "$METEOR_CLI" run "$PLATFORM" --port 3360 --mobile-server http://127.0.0.1:3360 \
  --settings settings-localstorage.json
```

Run `maestro --device "$DEVICE_ID" test tools/native-tests/flows/oauth-providers.yaml`
from the checkout. The flow approves each provider, verifies the provider ID
returned by a method on the signed-in connection, logs out, and declines the
next attempt. Google uses a fixture Cordova plugin for its native SDK callback.
The other services use the InAppBrowser. Keep this fixture on a local test
server since its account-reset and simulated-provider endpoints are test APIs.

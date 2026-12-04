# Dynamic Import Auth

Maintained by [Chris (wildhart)](https://github.com/wildhart). For questions and feedback, use the [Meteor forum thread](https://forums.meteor.com/t/new-package-wildhart-dynamic-import-auth-require-auth-for-lazy-loaded-code/64827) or [GitHub issues](https://github.com/wildhart/meteor.dynamic-import-auth/issues).

## Use case

`wildhart:dynamic-import-auth` checks the user's session before serving lazily loaded client code. For example, a staff-only app can send the sign-in screen in the main bundle and wait until the user signs in before serving the staff screens. The package uses the HttpOnly login cookie from `accounts-base` and the authentication middleware from `accounts-express`.

## Set up the package

Use Meteor 3.5 or later and serve the app and its chunks from the same origin. The package README recommends Meteor 3.5.2 or later for fixes to the cookie flow.

```bash
meteor add accounts-express wildhart:dynamic-import-auth
```

Enable the cookie endpoints in your server entry point:

```js
import { Accounts } from 'meteor/accounts-base';

Accounts.config({ useHttpOnlyCookies: true });
```

Enable the browser side of the cookie flow in your settings file and run or deploy the app with those settings:

```json
{
  "public": {
    "packages": {
      "accounts": { "useHttpOnlyCookies": true },
      "dynamic-import": { "useLocationOrigin": true }
    }
  }
}
```

By default, this protects lazy code served by Meteor's dynamic import endpoint, including lazy modules from Atmosphere packages in an Rspack app. For Rspack application code, enable the production chunk gate in your server entry point using a package release that supports it:

```js
import { DynamicImportAuth } from 'meteor/wildhart:dynamic-import-auth';

DynamicImportAuth.configure({ rspack: true });
```

Serve those chunk URLs through Meteor and exclude them from CDN and service worker caching. Keep the public sign-in screen and its styles available before login. The [Rspack setup guide](https://github.com/wildhart/meteor.dynamic-import-auth#rspack) shows how to move eager styles out of the protected chunk directory if needed.

## Load a screen after login

```js
import { deferUntilLoggedIn } from 'meteor/wildhart:dynamic-import-auth';

const loadStaffPage = deferUntilLoggedIn(
  () => import('/imports/ui/StaffPage.js'),
  { name: 'StaffPage' },
);
```

The wrapper waits for login and cookie synchronization before loading the module. To require more than a valid login, pass an `authorize(userId, req)` callback to `DynamicImportAuth.configure` and check staff membership or a role on the server. Use `enforce: false` to report requests that would be denied during rollout, then enable enforcement when the pre-login flow is ready.

The main bundle remains public, and browsers can retain code they have already received. Keep secrets in server-only modules and authorize server operations and publications separately.

## Links

- [Atmosphere package](https://atmospherejs.com/wildhart/dynamic-import-auth)
- [Package README and full API](https://github.com/wildhart/meteor.dynamic-import-auth)

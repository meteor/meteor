# Accounts

## Accounts-base {#accounts-base}

The Meteor Accounts system builds on top of the `userId` support in
[`publish`](./meteor#Subscription-userId) and [`methods`](./meteor#methods-userId). The core
packages add the concept of user documents stored in the database, and
additional packages add [secure password authentication](#passwords),
[integration with third party login services](#Meteor-loginWith%3CExternalService%3E),
and a [pre-built userinterface](/packages/accounts-ui.html).

The basic Accounts system is in the `accounts-base` package, but
applications typically include this automatically by adding one of the
login provider packages: `accounts-password`, `accounts-facebook`,
`accounts-github`, `accounts-google`, `accounts-meetup`,
`accounts-twitter`, or `accounts-weibo`.

Read more about customizing user accounts in the [Accounts](/tutorials/accounts/accounts) article in the Meteor Guide.

### Accounts with Session Storage {#accounts-session-storage}

By default, Meteor uses Local Storage to store, among other things, login tokens in your browser session. But, for some applications, it makes sense to use Session Storage instead. Session Storage will not persist across client sessions. You can achieve this by adding this to your settings:

```json
{
  // ... all other settings,
  "public": {
    // ... all your public settings
    "packages": {
      "accounts": {
        "clientStorage": "session"
      }
    }
  }
}
```

### Accounts with HttpOnly Cookies {#accounts-httponly-cookies}

Meteor 3.5 introduces a native flow to keep the persistent resume token in an HttpOnly cookie instead of in Web Storage. This keeps the durable copy out of script-readable storage and pairs with in-memory client storage. The client still requests the resume token into memory when it authenticates DDP, so this does not protect the token from a malicious script that is actively running in the application origin. Enable the feature with two small changes:

1. On the server, call `Accounts.config` during startup and set both options:

   ```ts
   import { Accounts } from "meteor/accounts-base";
   import { Meteor } from "meteor/meteor";

   Meteor.startup(() => {
     Accounts.config({
       clientStorage: "none",
       useHttpOnlyCookies: true,
     });
   });
   ```

2. Surface the same flags to the client via settings so the browser-side Accounts instance starts with the right defaults:

   ```json
   {
     "public": {
       "packages": {
         "accounts": {
           "clientStorage": "none",
           "useHttpOnlyCookies": true
         }
       }
     }
   }
   ```

After restarting the app and logging in, `Meteor.loginToken*` keys should no longer appear in `localStorage`. Instead, the browser receives an HttpOnly `meteor_login_token` cookie and the client keeps credentials in memory only for the active tab. If you later disable the feature, remember to revert both the server configuration and the public settings so that Accounts resumes using Web Storage.

The server-side `useHttpOnlyCookies` option is what enables the `/_accounts/cookie/set`, `/_accounts/cookie/refresh` and `/_accounts/cookie/clear` endpoints. When it is not set, the endpoints are not served and requests to them return `404`. Applications that never opted in expose nothing.

#### Cookie endpoint protections {#accounts-httponly-cookies-protections}

Because the cookie is an ambient credential, the endpoints that write it only accept requests from your own application:

- `POST /_accounts/cookie/set` and `POST /_accounts/cookie/clear` require a trusted origin. The server accepts the request when the browser sends `Sec-Fetch-Site: same-origin`, or when the `Origin` header matches the origin of `ROOT_URL`, the origin of the request `Host`, or one of the origins listed in `httpOnlyCookieAllowedOrigins`. Configured origins receive credentialed CORS responses (including preflight support); anything else is rejected with `403`.
- `POST /_accounts/cookie/set` requires `Content-Type: application/json`, a body of at most 4 KB, and a `token` that belongs to a user and has not expired. Unknown or expired tokens are rejected with `401` and no cookie is written.
- The cookie is issued with `HttpOnly`, `SameSite=Strict`, `Path=/` and, over HTTPS, `Secure`.
- All three endpoints are rate limited per client address (30 requests per 10 seconds by default). Behind a reverse proxy, set the `HTTP_FORWARDED_COUNT` environment variable so the real client address is used, exactly as for DDP connections.

If custom browser code calls the cookie set or clear endpoint from another trusted origin, list that origin explicitly. The built-in Accounts client uses relative, same-origin endpoint URLs; this allowlist does not make it target a remote server automatically.

```ts
Accounts.config({
  useHttpOnlyCookies: true,
  httpOnlyCookieAllowedOrigins: ["https://app.example.com", "https://www.example.com"],
  // Optional: tune or disable the per-address rate limit
  httpOnlyCookieRateLimit: { max: 60, windowMs: 10_000 },
});
```

The allowlist does not bypass browser cookie policy. Because the login cookie remains `SameSite=Strict`, an allowed page must also be same-site with the cookie endpoint for the browser to persist and send the cookie; different ports or trusted sibling subdomains are supported, while an unrelated cross-site domain is not.

#### Changes in Meteor 3.5.5 {#accounts-httponly-cookies-3-5-5}

Meteor 3.5.5 hardens the cookie endpoints. If your app enabled HttpOnly cookies on an earlier 3.5 release, check these changes before you upgrade:

- The server no longer reads `Meteor.settings.public.packages.accounts.useHttpOnlyCookies`. That public setting now configures only the client. Enable the endpoints on the server with `Accounts.config({ useHttpOnlyCookies: true })` or with `useHttpOnlyCookies` in `Meteor.settings.packages.accounts`. If only the public setting is `true`, the endpoints return `404` and cookie login stops working.
- Earlier 3.5 releases accepted cookie requests from any site. Now `POST /_accounts/cookie/set` and `POST /_accounts/cookie/clear` return `403` unless the request comes from a trusted origin, and `GET /_accounts/cookie/refresh` returns `403` when the browser marks the request as cross-site.
- Earlier 3.5 releases wrote any token string they received into the cookie. Now `POST /_accounts/cookie/set` writes the cookie only when the request sends JSON with a valid, unexpired login token.
- The cookie uses `SameSite=Strict` instead of `SameSite=Lax`. Browsers do not send it on the first navigation from another site to your app, so code that authenticates that first request with the cookie must change. A cookie that an earlier release wrote is replaced the next time the client logs in or resumes its session.
- The endpoints have a rate limit of 30 requests per 10 seconds per client address. Behind a reverse proxy, set `HTTP_FORWARDED_COUNT`. Otherwise every browser shares the proxy address and its limit. Use `httpOnlyCookieRateLimit` to change the limit.
- The client resumes valid HttpOnly-cookie sessions after temporary network errors, rate limits or server errors, while cancelling stale retries after logout or another successful login. It retries the cookie refresh request after a network error, a `429` response or a `5xx` response, waiting 250 ms, 1 s, 3 s and 7 s between attempts, so the five attempts span the default 10-second limit window. It does not retry a `401` response. If the last attempt fails, that page load starts logged out.

<ApiBox name="Meteor.user" hasCustomExample/>

Retrieves the user record for the current user from
the [`Meteor.users`](#Meteor-users) collection.

On the client, the available fields will be those that
are published from the server (other fields won't be available on the
client). By default the server publishes `username`, `emails`, and
`profile` (writable by user). See [`Meteor.users`](#Meteor-users) for more on
the fields used in user documents.

On the server, this will fetch the record from the database. To improve the
latency of a method that uses the user document multiple times, save the
returned record to a variable instead of re-calling `Meteor.user()`.

Fetching the full user document can cause unnecessary database usage on the
server and over-reactivity on the client, particularly if you store lots of
custom data on it. Therefore it is recommended to use the `options`
parameter to only fetch the fields you need:

```js
import { Meteor } from "meteor/meteor";
const userName = Meteor.user({ fields: { "profile.name": 1 } }).profile.name;
```

<ApiBox name="Meteor.userAsync" hasCustomExample/>

Same as [`Meteor.user`](#Meteor-user), but returns a promise and is available on the server.

```js
import { Meteor } from "meteor/meteor";
const user = await Meteor.userAsync();
```

<ApiBox name="Meteor.userId" />

<ApiBox name="Meteor.users" />

This collection contains one document per registered user. Here's an example
user document:

```js
{
  _id: 'QwkSmTCZiw5KDx3L6',  // Meteor.userId()
  username: 'cool_kid_13', // Unique name
  emails: [
    // Each email address can only belong to one user.
    { address: 'cool@example.com', verified: true },
    { address: 'another@different.com', verified: false }
  ],
  createdAt: new Date('Wed Aug 21 2013 15:16:52 GMT-0700 (PDT)'),
  profile: {
    // The profile is writable by the user by default.
    name: 'Joe Schmoe'
  },
  services: {
    facebook: {
      id: '709050', // Facebook ID
      accessToken: 'AAACCgdX7G2...AbV9AZDZD'
    },
    resume: {
      loginTokens: [
        { token: '97e8c205-c7e4-47c9-9bea-8e2ccc0694cd',
          when: 1349761684048 }
      ]
    }
  }
}
```

A user document can contain any data you want to store about a user. Meteor
treats the following fields specially:

- `username`: a unique String identifying the user.
- `emails`: an Array of Objects with keys `address` and `verified`;
  an email address may belong to at most one user. `verified` is
  a Boolean which is true if the user has [verified the address](#Accounts-verifyEmail) with a token sent over email.
- `createdAt`: the Date at which the user document was created.
- `profile`: an Object which the user can create and update with any data.
  Do not store anything on `profile` that you wouldn't want the user to edit
  unless you have a deny rule on the `Meteor.users` collection.
- `services`: an Object containing data used by particular
  login services. For example, its `reset` field contains
  tokens used by [forgot password](#Accounts-forgotPassword) links,
  and its `resume` field contains tokens used to keep you
  logged in between sessions.

Like all [Mongo.Collection](./collections.md)s, you can access all
documents on the server, but only those specifically published by the server are
available on the client. You can also use all Collection methods, for instance
`Meteor.users.removeAsync` on the server to delete a user.

By default, the current user's `username`, `emails` and `profile` are
published to the client. You can publish additional fields for the
current user with:

::: code-group

```js [server.js]
Meteor.publish("userData", function () {
  if (this.userId) {
    return Meteor.users.find(
      { _id: this.userId },
      {
        fields: { other: 1, things: 1 },
      }
    );
  } else {
    this.ready();
  }
});
```

```js [client.js]
Meteor.subscribe("userData");
```

:::
If the autopublish package is installed, information about all users
on the system is published to all clients. This includes `username`,
`profile`, and any fields in `services` that are meant to be public
(eg `services.facebook.id`,
`services.twitter.screenName`). Additionally, when using autopublish
more information is published for the currently logged in user,
including access tokens. This allows making API calls directly from
the client for services that allow this.

Users are by default allowed to specify their own `profile` field with
[`Accounts.createUser`](#Accounts-createUser) and modify it with
`Meteor.users.update`. To allow users to edit additional fields, use
[`Meteor.users.allow`](./collections.md#Mongo-Collection-allow). To forbid users from making any modifications to
their user document:

```js
import { Meteor } from "meteor/meteor";
Meteor.users.deny({ update: () => true });
```

<ApiBox name="Meteor.loggingIn" />

For example, [the `accounts-ui` package](../packages/accounts-ui.md) uses this to display an
 

animation while the login request is being processed.

<ApiBox name="Meteor.loggingOut" />

<ApiBox name="Meteor.logout" />

<ApiBox name="Meteor.logoutAsync" />

<ApiBox name="Meteor.logoutAllClients" />

<ApiBox name="Meteor.logoutAllClientsAsync" />

Available since Meteor 3.5. Logs the current user out of *every* device, including the browser where the call originated. Useful for "sign out everywhere" actions in security settings:

```js
import { Meteor } from "meteor/meteor";

await Meteor.logoutAllClientsAsync();
```

Compare with `Meteor.logoutOtherClients` below, which keeps the calling browser logged in.

<ApiBox name="Meteor.logoutOtherClients" />

<ApiBox name="Meteor.logoutOtherClientsAsync" />

For example, when called in a user's browser, connections in that browser
remain logged in, but any other browsers or DDP clients logged in as that user
will be logged out.

<ApiBox name="Meteor.loginWithPassword" />

<ApiBox name="Meteor.loginWithPasswordAsync" />

Available since Meteor 3.5. The promise-returning counterpart to `Meteor.loginWithPassword`. Use it inside `async` functions where `await` reads more naturally than a callback. The login attempt info object that the callback would have received is the resolved value of the promise; failures reject with the same `Error` you would have seen on the callback's first argument.

```js
import { Meteor } from "meteor/meteor";

try {
  const loginDetails = await Meteor.loginWithPasswordAsync("alice@example.com", "hunter2");
  console.log("Logged in via", loginDetails.type);
} catch (error) {
  if (error.error === "no-2fa-code") {
    // prompt the user for their 2FA code, then call loginWithPasswordAnd2faCode
  } else {
    console.error("Login failed:", error);
  }
}
```

This function is provided by the `accounts-password` package and accepts the same arguments and produces the same errors as `Meteor.loginWithPassword`.

If there are multiple users with a username or email only differing in case, a case sensitive match is required. Although `createUser` won't let you create users with ambiguous usernames or emails, this could happen with existing databases or if you modify the users collection directly.

This method can fail throwing one of the following errors:

- "Unrecognized options for login request [400]" if `user` or `password` is undefined.
- "Match failed [400]" if `user` isn't an Object or String, or `password` isn't a String.
- "User not found [403]" if the email or username provided in `user` doesn't belong to a registered user.
- "Incorrect password [403]" if the password provided is incorrect.
- "User has no password set [403]" if `user` doesn't have a password.

This function is provided by the `accounts-password` package. See the
[Passwords](#passwords) section below.

<ApiBox name="Meteor.loginWithToken" />

<ApiBox name="Meteor.loginWithTokenAsync" />

Logs the user in using a valid Meteor login token (also called a resume token). This is typically used to restore a user's session across browser reloads, between tabs, or across DDP connections (such as in multi-server setups).

**Arguments:**
- `token` (`String`): The login token to use for authentication. Usually obtained from `Accounts._storedLoginToken()` or from a previous login session.
- `callback` (`Function`, optional): Called with no arguments on success, or with a single `Error` argument on failure.

**Returns:**
- `void`

**Usage example:**
```js
import { Meteor } from "meteor/meteor";
const token = Accounts._storedLoginToken();
Meteor.loginWithToken(token, (error) => {
  if (error) {
    console.error("Login with token failed", error);
  } else {
    console.log("Logged in with token!");
  }
});
```

**Notes:**
- If the token is invalid, expired, or revoked, the callback will be called with an error and the user will not be logged in.
- This method is used internally by Meteor to automatically restore login state on page reload and across tabs.
- Can be used with custom DDP connections to authenticate across multiple Meteor servers sharing the same database.

Available since Meteor 3.5, `Meteor.loginWithTokenAsync` is the promise-returning counterpart. Use it from `async` functions instead of passing a callback:

```js
import { Accounts } from "meteor/accounts-base";
import { Meteor } from "meteor/meteor";

const token = Accounts._storedLoginToken();
try {
  await Meteor.loginWithTokenAsync(token);
  console.log("Session restored");
} catch (error) {
  console.error("Token login failed:", error);
}
```

<ApiBox name="Meteor.loginWith<ExternalService>" />

Available functions are:

- `Meteor.loginWithMeteorDeveloperAccount`
- `Meteor.loginWithFacebook`
  - `options` may also include [Facebook's `auth_type` parameter](https://developers.facebook.com/docs/facebook-login/manually-build-a-login-flow#reaskperms)
- `Meteor.loginWithGithub`
- `Meteor.loginWithGoogle`
  - `options` may also include [Google's additional URI parameters](https://developers.google.com/identity/protocols/OpenIDConnect#authenticationuriparameters)
- `Meteor.loginWithMeetup`
- `Meteor.loginWithTwitter`
  - `options` may also include [Twitter's `force_login` parameter](https://dev.twitter.com/oauth/reference/get/oauth/authenticate)
- `Meteor.loginWithWeibo`

These functions initiate the login process with an external
service (eg: Facebook, Google, etc), using OAuth. When called they open a new pop-up
window that loads the provider's login page. Once the user has logged in
with the provider, the pop-up window is closed and the Meteor client
logs in to the Meteor server with the information provided by the external
service.

<h3 id="requestpermissions" name="requestpermissions">Requesting Permissions</h3>

In addition to identifying the user to your application, some services
have APIs that allow you to take action on behalf of the user. To
request specific permissions from the user, pass the
`requestPermissions` option the login function. This will cause the user
to be presented with an additional page in the pop-up dialog to permit
access to their data. The user's `accessToken` &mdash; with permissions
to access the service's API &mdash; is stored in the `services` field of
the user document. The supported values for `requestPermissions` differ
for each login service and are documented on their respective developer
sites:

- Facebook: <http://developers.facebook.com/docs/authentication/permissions/>
- GitHub: <http://developer.github.com/v3/oauth/#scopes>
- Google: <https://developers.google.com/identity/protocols/googlescopes>
- Meetup: <http://www.meetup.com/meetup_api/auth/#oauth2-scopes>
- Twitter, Weibo, Meteor developer accounts: `requestPermissions` currently not supported

External login services typically require registering and configuring
your application before use. The configuration is stored in the
`ServiceConfiguration.configurations` collection, which is exported by the
`service-configuration` package. Set it from your server code or from
`Meteor.settings`, as described below. In development, the
[`accounts-ui` package](../packages/accounts-ui.md) can also walk you through
configuring each service from the browser.

## Configuring Services {#service-configuration}

First, add the service configuration package:

```bash
meteor add service-configuration
```

Then, inside the server of your app (this example is for the Weibo service), import `ServiceConfiguration`:

```js
import { ServiceConfiguration } from "meteor/service-configuration";
await ServiceConfiguration.configurations.upsertAsync(
  { service: "weibo" },
  {
    $set: {
      loginStyle: "popup",
      clientId: "1292962797", // See table below for correct property name!
      secret: "75a730b58f5691de5522789070c319bc",
    },
  }
);
```

Since Meteor 2.7 you no longer need to manually set the configuration and instead can use Meteor settings by setting your services under `Meteor.settings.packages.service-configuration.<service>`. All the properties can be set under the service and will be added to the database as is, so make sure that they are correct. For the example above, the settings would look like:

```json
{
  "packages": {
    "service-configuration": {
      "weibo": {
        "loginStyle": "popup",
        "clientId": "1292962797",
        "secret": "75a730b58f5691de5522789070c319bc"
      }
    }
  }
}
```

The correct property name to use for the API identifier (i.e. `clientId` in the above example) depends on the login service being used, so be sure to use the correct one:

| Property Name | Services                                                 |
| ------------- | -------------------------------------------------------- |
| `appId`       | Facebook                                                 |
| `clientId`    | Github, Google, Meetup, Meteor Developer Accounts, Weibo |
| `consumerKey` | Twitter                                                  |

::: warning Configuring services from the client
The `accounts-ui` configuration dialog saves credentials through the
`configureLoginService` method, which accepts the first configuration for a
service from any client. So that visitors cannot configure a service before
you do, clients can call it only in development. In production, configure
services on the server or in `Meteor.settings`. To change this default, set
the `allowClientServiceConfiguration` option of
[`Accounts.config`](#AccountsCommon-config). See
[Using the accounts-ui dialog](../packages/service-configuration.md#client-configuration)
for details.
:::

Additionally, each external service has its own login provider package and login function. For
example, to support GitHub login, run the following in your terminal:

```bash
meteor add accounts-github
```

and use the `Meteor.loginWithGithub` function:

```js
import { Meteor } from "meteor/meteor";
Meteor.loginWithGithub(
  {
    requestPermissions: ["user", "public_repo"],
  },
  (error) => {
    if (error) {
      Session.set("errorMessage", error.reason || "Unknown error");
    }
  }
);
```

Login service configuration is sent from the server to the client over DDP when
your app starts up; you may not call the login function until the configuration
is loaded. The function `Accounts.loginServicesConfigured()` is a reactive data
source that will return true once the login service is configured; you should
not make login buttons visible or active until it is true.

Ensure that your [`$ROOT_URL`](./meteor.md#Meteor-absoluteUrl) matches the authorized
domain and callback URL that you configure with the external service (for
instance, if you are running Meteor behind a proxy server, `$ROOT_URL` should be
the externally-accessible URL, not the URL inside your proxy).

## Manual service configuration {#manual-service-configuration}

You can use `Accounts.loginServiceConfiguration` to view and edit the settings collection:

```js
import { Accounts } from "meteor/accounts-base";
Accounts.loginServiceConfiguration.find();
```

## Popup versus redirect flow {#popup-vs-redirect-flow}

When configuring OAuth login with a provider (such as Facebook or Google), Meteor lets you choose a popup- or redirect-based flow. In a popup-based flow, when a user logs in, they will be prompted to login at the provider in a popup window. In a redirect-based flow, the user's whole browser window will be redirected to the login provider, and the window will redirect back to your app when the login is completed.

You can also pick which type of login to do by passing an option to [`Meteor.loginWith<ExternalService>`](#Meteor-loginWith%3CExternalService%3E)

Usually, the popup-based flow is preferable because the user will not have to reload your whole app at the end of the login flow. However, the popup-based flow requires browser features such as `window.close` and `window.opener` that are not available in all mobile environments. In particular, we recommend using `Meteor.loginWith<ExternalService>({ loginStyle: 'redirect' })` in the following environments:

- Inside UIWebViews (when your app is loaded inside a mobile app)
- In Safari on iOS8 (`window.close` is not supported due to a bug)

<ApiBox name="currentUser" />

<ApiBox name="loggingIn" />

<ApiBox name="Accounts.ui.config" hasCustomExample/>

Example:

```js
import { Accounts } from "meteor/accounts-base";

Accounts.ui.config({
  requestPermissions: {
    facebook: ["user_likes"],
    github: ["user", "repo"],
  },
  requestOfflineToken: {
    google: true,
  },
  passwordSignupFields: "USERNAME_AND_OPTIONAL_EMAIL",
});
```

Since Meteor 2.7 you can configure these in your Meteor settings under `Meteor.settings.public.packages.accounts-ui-unstyled`.

## Multi-server {#multi-server}

The `accounts-base` package exports two constructors, called
`AccountsClient` and `AccountsServer`, which are used to create the
`Accounts` object that is available on the client and the server,
respectively.

This predefined `Accounts` object (along with similar convenience methods
of `Meteor`, such as [`Meteor.logout`](#Meteor-logout)) is sufficient to
implement most accounts-related logic in Meteor apps. Nevertheless, these
two constructors can be instantiated more than once, to create multiple
independent connections between different accounts servers and their
clients, in more complicated authentication situations.

<ApiBox name="AccountsCommon"/>

The `AccountsClient` and `AccountsServer` classes share a common
superclass, `AccountsCommon`. Methods defined on
`AccountsCommon.prototype` will be available on both the client and the
server, via the predefined `Accounts` object (most common) or any custom
`accountsClientOrServer` object created using the `AccountsClient` or
`AccountsServer` constructors (less common).

Here are a few of those methods:

<ApiBox name="AccountsCommon#userId" instanceName="accountsCommon"/>

<ApiBox name="AccountsCommon#user" instanceName="accountsCommon"/>

<ApiBox name="AccountsCommon#config" instanceName="accountsCommon"/>

From Meteor 2.5 you can set these in your Meteor settings under `Meteor.settings.packages.accounts-base`. Note that due to the nature of settings file you won't be able to set parameters that require functions.

<ApiBox name="AccountsCommon#onLogin" instanceName="accountsCommon"/>

See description of [AccountsCommon#onLoginFailure](#AccountsCommon-onLoginFailure)
for details.

<ApiBox name="AccountsCommon#onLoginFailure" instanceName="accountsCommon"/>

Either the `onLogin` or the `onLoginFailure` callbacks will be called
for each login attempt. The `onLogin` callbacks are called after the
user has been successfully logged in. The `onLoginFailure` callbacks are
called after a login attempt is denied.

These functions return an object with a single method, `stop`. Calling
`stop()` unregisters the callback.

On the server, the callbacks get a single argument, the same attempt info
object as [`validateLoginAttempt`](#AccountsServer-validateLoginAttempt). On the
client, the callback argument is an object containing a single `error`
property set to the `Error`-object which was received from the failed login
attempt.

On the client, callbacks passed to `onLogin` and `onLoginFailure` can be
async functions. They will be awaited before proceeding.
This can affect when login, logout, and reconnect flows are considered complete,
including when `Meteor.loggingIn()` and `Meteor.loggingOut()` return to `false`.

::: warning
Async client-side login hooks are awaited sequentially before the originating call resolves. A slow `await` inside `onLogin` (e.g. a network round-trip to your analytics backend) will visibly delay the user's login. Keep client hooks fast or fire-and-forget the slow work:

```js
import { Accounts } from "meteor/accounts-base";

Accounts.onLogin(async ({ user }) => {
  // OK: a quick local enrichment
  await Meteor.callAsync("profile.touchLastSeen");

  // Don't block the login on slow work — fire-and-forget instead
  void fetch("/analytics/login", {
    method: "POST",
    body: JSON.stringify({ userId: user._id }),
  });
});
```
:::

Example — async client hooks for audit logging:

```js
import { Accounts } from "meteor/accounts-base";

const loginHandle = Accounts.onLogin(async ({ user }) => {
  await Meteor.callAsync("audit.recordLogin", { userId: user._id });
});

const failureHandle = Accounts.onLoginFailure(async ({ error }) => {
  await Meteor.callAsync("audit.recordLoginFailure", {
    reason: error.reason,
  });
});

// Both registrations return a handle with a stop() method.
// Call stop() when the hook is no longer needed (e.g. on component unmount).
```

<ApiBox name="AccountsCommon#onLogout" instanceName="accountsCommon" hasCustomExample/>

On the server, the `func` callback receives a single argument with the object below. On the
client, no arguments are passed. On the client, callbacks can be async functions and will be awaited.

Like `onLogin` and `onLoginFailure`, this function returns an object with a
single method, `stop`. Calling `stop()` unregisters the callback.

```js
import { AccountsCommon } from "meteor/accounts-base";
const options = {
  //...
};
const accountsCommon = new AccountsCommon(options);

accountsCommon.onLogout(({ user, connection, collection }) => {
  console.log(user);
  //        ˆˆˆˆˆˆ The Meteor user object of the user which just logged out
  console.log(connection);
  //        ˆˆˆˆˆˆ The connection object the request came in on. See
  //               `Meteor.onConnection` for details.

  console.log(collection);
  //        ˆˆˆˆˆˆ The `collection` The name of the Mongo.Collection or the
  //               Mongo.Collection object to hold the users.
});
```

<ApiBox name="AccountsClient"/>

At most one of `options.connection` and `options.ddpUrl` should be
provided in any instantiation of `AccountsClient`. If neither is provided,
`Meteor.connection` will be used as the `.connection` property of the
`AccountsClient` instance.

Note that `AccountsClient` is currently available only on the client, due
to its use of browser APIs such as `window.localStorage`. In principle,
though, it might make sense to establish a client connection from one
server to another remote accounts server. Please [let us
know](https://github.com/meteor/meteor/wiki/Contributing-to-Meteor#feature-requests)
if you find yourself needing this server-to-server functionality.

These methods are defined on `AccountsClient.prototype`, and are thus
available only on the client:

<ApiBox name="AccountsClient#loggingIn" instanceName="accountsClient"/>

<ApiBox name="AccountsClient#logout" instanceName="accountsClient"/>

<ApiBox name="AccountsClient#logoutAllClients" instanceName="accountsClient"/>

<ApiBox name="AccountsClient#logoutOtherClients" instanceName="accountsClient"/>

<ApiBox name="AccountsServer"/>

These methods are defined on `AccountsServer.prototype`, and are thus
available only on the server:

<ApiBox name="AccountsServer#validateNewUser" instanceName="accountsServer"/>

This can be called multiple times. If any of the functions return `false` or
throw an error, the new user creation is aborted. To set a specific error
message (which will be displayed by [`accounts-ui`](../packages/accounts-ui.md)), throw a new
[`Meteor.Error`](./meteor#meteor-api).

Example:

```js
import { Accounts } from "meteor/accounts-base";

// Validate username, sending a specific error message on failure.
Accounts.validateNewUser((user) => {
  if (user.username && user.username.length >= 3) {
    return true;
  } else {
    throw new Meteor.Error(403, "Username must have at least 3 characters");
  }
});

// Validate username, without a specific error message.
Accounts.validateNewUser((user) => {
  return user.username !== "root";
});
```

If the user is being created as part of a login attempt from a client (eg,
calling [`Accounts.createUser`](#Accounts-createUser) from the client, or
[logging in for the first time with an external
service](#meteor_loginwithexternalservice)), these callbacks are called _before_
the [`Accounts.validateLoginAttempt`](#Accounts-validateLoginAttempt)
callbacks. If these callbacks succeed but those fail, the user will still be
created but the connection will not be logged in as that user.

<ApiBox name="AccountsServer#onCreateUser" instanceName="accountsServer" hasCustomExample/>

Use this when you need to do more than simply accept or reject new user
creation. With this function you can programmatically control the
contents of new user documents.

The function you pass will be called with two arguments: `options` and
`user`. The `options` argument comes
from [`Accounts.createUser`](#Accounts-createUser) for
password-based users or from an external service login flow. `options` may come
from an untrusted client so make sure to validate any values you read from
it. The `user` argument is created on the server and contains a
proposed user object with all the automatically generated fields
required for the user to log in, including a temporary `_id` (the final _id is
generated upon document insertion and not available in this function).

The function should return the user document (either the one passed in or a
newly-created object) with whatever modifications are desired. The returned
document is inserted directly into the [`Meteor.users`](#Meteor-users) collection.

The default create user function simply copies `options.profile` into
the new user document. Calling `onCreateUser` overrides the default
hook. This can only be called once.

Example:

```js
import { Accounts } from "meteor/accounts-base";
// Support for playing D&D: Roll 3d6 for dexterity.
Accounts.onCreateUser((options, user) => {
  const customizedUser = Object.assign(
    {
      dexterity: _.random(1, 6) + _.random(1, 6) + _.random(1, 6),
    },
    user
  );

  // We still want the default hook's 'profile' behavior.
  if (options.profile) {
    customizedUser.profile = options.profile;
  }

  return customizedUser;
});
```

<ApiBox name="AccountsServer#validateLoginAttempt" instanceName="accountsServer" hasCustomExample/>

Call `validateLoginAttempt` with a callback to be called on login
attempts. It returns an object with a single method, `stop`. Calling
`stop()` unregisters the callback.

When a login attempt is made, the registered validate login callbacks
are called with a single argument, you can check the example:

```js
import { AccountsServer } from "meteor/accounts-base";
const options = {
  //...
};
const accountsServer = new AccountsServer(options);

accountsServer.validateLoginAttempt(
  ({
    type, // String
    allowed, // Boolean
    error, // Error
    user, // Object
    connection, // Object
    collection, // Object
    methodName, // String
    methodArguments, // Array<String>
  }) => {
    console.log(type);
    //        ˆˆˆˆˆˆ   The service name, such as "password" or "twitter".

    console.log(allowed);
    //        ˆˆˆˆˆˆ   Whether this login is allowed and will be successful (if not aborted
    //                 by any of the validateLoginAttempt callbacks). False if the login
    //                 will not succeed (for example, an invalid password or the login was
    //                 aborted by a previous validateLoginAttempt callback).

    console.log(error);
    //        ˆˆˆˆˆˆ   When `allowed` is false, the exception describing why the login
    //                 failed. It will be a `Meteor.Error` for failures reported to the
    //                 user (such as invalid password), and can be a another kind of
    //                 exception for internal errors.

    console.log(user);
    //        ˆˆˆˆˆˆ   When it is known which user was attempting to login,
    //                 the Meteor user object. This will always be present for successful logins.

    console.log(connection);
    //            ˆˆˆˆˆˆ The `connection` object the request came in on. See
    //                   [`Meteor.onConnection`](#meteor_onconnection) for details.

    console.log(collection);
    //            ˆˆˆˆˆˆ The `collection` The name of the Mongo.Collection or the
    //                   Mongo.Collection object to hold the users.

    console.log(methodName);
    //            ˆˆˆˆˆˆ The name of the Meteor method being used to login.
    //                   For example, "login", "loginWithPassword", or "loginWith<ExternalService>".

    console.log(methodArguments);
    //            ˆˆˆˆˆˆ An array of the arguments passed to the login method.
    //                   For example, `["username", "password"]`
  }
);
```

A validate login callback must return a truthy value for the login to
proceed. If the callback returns a falsy value or throws an
exception, the login is aborted. Throwing a `Meteor.Error` will
report the error reason to the user.

To end a session when your app rejects a resume, call
`attempt.rejectAndRevokeResumeToken()` inside the validator. For example,
`sessionIsIdle` below represents your app's inactivity check:

```js
Accounts.validateLoginAttempt(async attempt => {
  if (attempt.allowed && attempt.type === "resume" && await sessionIsIdle(attempt)) {
    return attempt.rejectAndRevokeResumeToken();
  }
  return true;
});
```

The helper returns `false`. Meteor removes the verified token presented by
this resume before reporting the login failure. Connections sharing that token
are disconnected, and sessions with their own tokens can continue. On other
login attempts the helper only rejects the login. Returning `false` or throwing
from a validator still rejects the attempt without requesting revocation.

All registered validate login callbacks are called, even if one of the callbacks
aborts the login. The later callbacks will see the `allowed` field set to
`false` since the login will now not be successful. This allows later callbacks
to override an error from a previous callback; for example, you could override
the "Incorrect password" error with a different message.

Validate login callbacks that aren't explicitly trying to override a previous
error generally have no need to run if the attempt has already been determined
to fail, and should start with

```js
if (!attempt.allowed) {
  return false;
}
```

<ApiBox name="AccountsServer#beforeExternalLogin" instanceName="accountsServer"  hasCustomExample/>

Use this hook if you need to validate that user from an external service should
be allowed to login or create account.

```js
import { AccountsServer } from "meteor/accounts-base";
const options = {
  //...
};
const accountsServer = new AccountsServer(options);

accountsServer.beforeExternalLogin(({ type, data, user }) => {
  console.log(type);
  //       ˆˆˆˆˆˆ The service name, such as "google" or "twitter". Is a String

  console.log(data);
  //       ˆˆˆˆˆˆ Data retrieved from the service (eg: email, name, etc)
  //              Is an Object.

  console.log(user);
  //       ˆˆˆˆˆˆ If user was found in the database that matches the criteria from the service,
  //              their data will be provided here. Is an Object.
});
```

You should return a `Boolean` value, `true` if the login/registration should
proceed or `false` if it should terminate. In case of termination
the login attempt will throw an error `403`, with the message: `Login forbidden`.

<ApiBox name="AccountsServer#setAdditionalFindUserOnExternalLogin" hasCustomExample instanceName="accountsServer"/>

When allowing your users to authenticate with an external service, the process will
eventually call `Accounts.updateOrCreateUserFromExternalService`. By default, this
will search for a user with the `service.<servicename>.id`, and if not found will
create a new user. As that is not always desirable, you can use this hook as an
escape hatch to look up a user with a different selector, probably by `emails.address` or `username`. Note the function will only be called if no user was found with the
`service.<servicename>.id` selector.

The function will be called with a single argument, the info object:

```js
import { AccountsServer } from "meteor/accounts-base";
const options = {
  //...
};
const accountsServer = new AccountsServer(options);

accountsServer.setAdditionalFindUserOnExternalLogin(
  ({ serviceName, serviceData, options }) => {
    // serviceName: String
    //   The external service name, such as "google" or "twitter".
    // serviceData: Object
    //   The data returned by the service oauth request.
    // options: Object
    //   An optional argument passed down from the oauth service that may contain
    //   additional user profile information. As the data in `options` comes from an
    //   external source, make sure you validate any values you read from it.
  }
);
```

The function should return either a user document or `undefined`. Returning a user
will result in the populating the `service.<servicename>` in your user document,
while returning `undefined` will result in a new user account being created.
If you would prefer that a new account not be created, you could throw an error
instead of returning.

Example:

```js
// If a user has already been created, and used their Google email, this will
// allow them to sign in with the Meteor.loginWithGoogle method later, without
// creating a new user.
Accounts.setAdditionalFindUserOnExternalLogin(
  async ({ serviceName, serviceData }) => {
    // Only link accounts when the provider returns an email.
    if (serviceName === "google" && serviceData.email) {
      // Security: linking by email lets anyone who controls that email at the
      // external provider sign in as this Meteor user. Only do this for
      // providers that verify email ownership.
      return await Accounts.findUserByEmail(serviceData.email);
    }
  }
);
```

<ApiBox name="AccountsServer#registerLoginHandler" instanceName="accountsServer"/>

Use this to register your own custom authentication method. This is also used by all of the other inbuilt accounts packages to integrate with the accounts system.

There can be multiple login handlers that are registered. When a login request is made, it will go through all these handlers to find its own handler.

The registered handler callback is called with a single argument, the `options` object which comes from the login method. For example, if you want to login with a plaintext password, `options` could be `{ user: { username: <username> }, password: <password> }`,or `{ user: { email: <email> }, password: <password> }`.

The login handler should return `undefined` if it's not going to handle the login request or else the login result object.

<h2 id="accounts_rate_limit">Rate Limiting</h2>

By default, there are rules added to the [`DDPRateLimiter`](./DDPRateLimiter.md)
that rate limit logins, new user registration, passwordless login token requests
and password reset calls to a limit of 5 requests per 10 seconds per session.
These are a basic solution to dictionary attacks where a malicious user attempts
to guess the passwords of legitimate users by attempting all possible passwords.

These rate limiting rules can be removed by calling
`Accounts.removeDefaultRateLimit()`. Please see the
[`DDPRateLimiter`](./DDPRateLimiter.md) docs for more information.

<ApiBox name="AccountsServer#addDefaultRateLimit" instanceName="accountsServer"/>

<ApiBox name="AccountsServer#removeDefaultRateLimit" instanceName="accountsServer"/>

## Passwords {#passwords}

The `accounts-password` package contains a full system for password-based
authentication. In addition to the basic username and password-based
sign-in process, it also supports email-based sign-in including
address verification and password recovery emails.

### Password encryption and security

Starting from `accounts-password:4.0.0`, you can choose which algorithm is used by the Meteor server to store passwords : either [bcrypt](http://en.wikipedia.org/wiki/Bcrypt) or
[Argon2](http://en.wikipedia.org/wiki/Argon2) algorithm. Both are robust and contribute to
protect against embarrassing password leaks if the server's database is
compromised.

Before version 4.0.0, `bcrypt` was the only available option. argon2 has been introduced because it is  considered the most secure option. This algorithm is specifically designed to resist GPU-based brute force attacks. For more details, see the [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).

As of January 2025, **`bcrypt` is still the default option** to enable a smooth transition. In the future, `argon2` will replace `bcrypt` as default and `bcrypt` option will be deprecated.

Passwords are hashed on the client using **SHA-256** algorithm before being sent to the server. This ensures that sensitive data is never transmitted in plain text. Once received by the server, the hashed value is further encrypted and securely stored in the `Meteor.users` collection.


**About the migration process from `bcrypt` to `argon2`**

The transition from `bcrypt` to `argon2` happens automatically upon user login. If Argon2 encryption is enabled in an existing application, each user's password is re-encrypted during their next successful login.
- Step 1: The password is first validated against the existing `bcrypt` hash.
- Step 2: If authentication succeeds, the password is re-encrypted using `Argon2`.
- Step 3: The new `Argon2` hash replaces the old `bcrypt` hash in the database.


To monitor the migration progress, you can count users still using bcrypt:
```js
const bcryptUsers = await Meteor.users.find({ "services.password.bcrypt": { $exists: true } }).countAsync();
const totalUsers = await Meteor.users.find({ "services.password": { $exists: true } }).countAsync();
console.log("Remaining users to migrate:", bcryptUsers, "/", totalUsers);
```
Once `bcryptUsers` reaches 0, the migration is complete.

**Enabling Argon2 encryption**

To enable Argon2 encryption, you need a small configuration change on the server: 

```js
Accounts.config({
    argon2Enabled: true,
});
```

**Configuring `argon2` parameters**

Once enabled, the `accounts-password` package allows customization of Argon2's parameters. The configurable options include:

- `type`: `argon2id` (provides a blend of resistance against GPU and side-channel attacks)
- `timeCost` (default: 2) – This controls the computational cost of the hashing process, affecting both the security level and performance.
- `memoryCost`: 19456 (19 MiB) - The amount of memory used by the algorithm in KiB per thread
- `parallelism`: 1 - The number of threads used by the algorithm

To update the values, use the following configuration:
```js
Accounts.config({
    argon2Enabled: true,
    argon2Type: "argon2id",
    argon2TimeCost: 2,
    argon2MemoryCost: 19456,
    argon2Parallelism: 1,
});
```

Other Argon2 parameters, such as `hashLength`, are kept to default values:
- `hashLength`: 32 bytes - The length of the hash output in bytes

The default values are the minimum [OWASP recommendations for Argon2 parameters](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#introduction). When updating these values, consider the trade-offs between security and performance on the target infrastructure.

For more information about Argon2's parameters, refer to the [argon2 options documentation](https://github.com/ranisalt/node-argon2/wiki/Options).


### Using passwords

To add password support to your application, run this command in your terminal:

```bash
meteor add accounts-password
```

> In addition to configuring the [`email`](./email.md) package's `MAIL_URL`, it is critical that you set proper values (specifically the `from` address) in [`Accounts.emailTemplates`](#Accounts-emailTemplates) to ensure proper delivery of e-mails! Starting in Meteor 3.5, leaving the `from` address unconfigured will generate a server console warning to alert you of potential silent email delivery failures.

You can construct your own user interface using the
functions below, or use the [`accounts-ui` package](../packages/accounts-ui.md) to
include a turn-key user interface for password-based sign-in.

<ApiBox name="Accounts.createUser" />

On the client, this function logs in as the newly created user on
successful completion. On the server, it returns the newly created user
id.

On the client, you must pass `password` and at least one of `username` or `email` &mdash; enough information for the user to be able to log in again later. If there are existing users with a username or email only differing in case, `createUser` will fail. The callback's `error.reason` will be `'Username already exists.'` or `'Email already exists.'` In the latter case, the user can then either [login](#Meteor-loginWithPassword) or [reset their password](#Accounts-resetPassword).

On the server, you do not need to specify `password`, but the user will not be able to log in until it has a password (eg, set with [`Accounts.setPasswordAsync`](#Accounts-setPasswordAsync)). To create an account without a password on the server and still let the user pick their own password, call `createUser` with the `email` option and then call [`Accounts.sendEnrollmentEmail`](#Accounts-sendEnrollmentEmail). This will send the user an email with a link to set their initial password.

By default the `profile` option is added directly to the new user document. To
override this behavior, use [`Accounts.onCreateUser`](#Accounts-onCreateUser).

This function is only used for creating users with passwords. The external
service login flows do not use this function.

Instead of modifying documents in the [`Meteor.users`](#Meteor-users) collection
directly, use these convenience functions which correctly check for case
insensitive duplicates before updates.

<ApiBox name="Accounts.createUserAsync" />

<ApiBox name="Accounts.createUserVerifyingEmail" />

<ApiBox name="Accounts.setUsername" />

<ApiBox name="Accounts.addEmailAsync" />

By default, an email address is added with `{ verified: false }`. Use
[`Accounts.sendVerificationEmail`](#Accounts-sendVerificationEmail) to send an
email with a link the user can use to verify their email address.

<ApiBox name="Accounts.removeEmail" />

<ApiBox name="Accounts.replaceEmailAsync" />

<ApiBox name="Accounts.verifyEmail" />

If the user trying to verify the email has 2FA enabled, this error will be thrown:

- "Email verified, but user not logged in because 2FA is enabled [2fa-enabled]": No longer signing in the user automatically if the user has 2FA enabled.

This function accepts tokens passed into the callback registered with
[`Accounts.onEmailVerificationLink`](#Accounts-onEmailVerificationLink).

<ApiBox name="Accounts.findUserByUsername" />

<ApiBox name="Accounts.findUserByEmail" />

Use the below functions to initiate password changes or resets from the server
or the client.

<ApiBox name="Accounts.changePassword" />

<ApiBox name="Accounts.forgotPassword" />

This triggers a call
to [`Accounts.sendResetPasswordEmail`](#Accounts-sendResetPasswordEmail)
on the server. When the user visits the link in this email, the callback
registered with [`Accounts.onResetPasswordLink`](#Accounts-onResetPasswordLink)
will be called.

If you are using the [`accounts-ui` package](../packages/accounts-ui.md), this is handled
automatically. Otherwise, it is your responsibility to prompt the user for the
new password and call `resetPassword`.

<ApiBox name="Accounts.resetPassword" />

This function accepts tokens passed into the callbacks registered with
[`AccountsClient#onResetPasswordLink`](#Accounts-onResetPasswordLink) and
[`Accounts.onEnrollmentLink`](#Accounts-onEnrollmentLink).

If the user trying to reset the password has 2FA enabled, this error will be thrown:

- "Changed password, but user not logged in because 2FA is enabled [2fa-enabled]": No longer signing in the user automatically if the user has 2FA enabled.

<ApiBox name="Accounts.setPasswordAsync" />

<ApiBox name="Accounts.sendResetPasswordEmail" />

When the user visits the link in this email, the callback registered with
[`AccountsClient#onResetPasswordLink`](#Accounts-onResetPasswordLink) will be called.

To customize the contents of the email, see
[`Accounts.emailTemplates`](#Accounts-emailTemplates).

<ApiBox name="Accounts.sendEnrollmentEmail" />

When the user visits the link in this email, the callback registered with
[`Accounts.onEnrollmentLink`](#Accounts-onEnrollmentLink) will be called.

To customize the contents of the email, see
[`Accounts.emailTemplates`](#Accounts-emailTemplates).

<ApiBox name="Accounts.sendVerificationEmail" />

When the user visits the link in this email, the callback registered with
[`Accounts.onEmailVerificationLink`](#Accounts-onEmailVerificationLink) will
be called.

Verification links expire after 3 days by default. Use the
`emailVerificationTokenExpirationInDays` option of
[`Accounts.config`](#AccountsCommon-config) to change this. Changing, resetting
or setting the user's password (`Accounts.changePassword`, `Accounts.resetPassword`,
`Accounts.setPasswordAsync`) revokes the user's outstanding verification links,
because they would otherwise still log the user in. Send a new verification
email if the address still needs to be verified.

To customize the contents of the email, see
[`Accounts.emailTemplates`](#Accounts-emailTemplates).

## Email Link Callbacks and URL Customization

When Meteor sends account-related emails, those emails contain URLs that users click
to complete actions like password reset. This section explains how these URLs work
and how to customize them.

### How Email URLs Work

By default, Meteor generates URLs using hash fragments:

- `https://yourapp.com/#/reset-password/TOKEN`
- `https://yourapp.com/#/verify-email/TOKEN`
- `https://yourapp.com/#/enroll-account/TOKEN`

**Security Note:** Hash fragments (the part after `#`) are intentionally used because
they are never sent to the server in HTTP requests. This prevents sensitive tokens
from appearing in server logs, proxy logs, or HTTP referrer headers.

When a user clicks these links, Meteor's client-side code automatically parses
`window.location.hash` and triggers the appropriate callback registered with
the functions below.

<ApiBox name="Accounts.onResetPasswordLink" />

<ApiBox name="Accounts.onEnrollmentLink" />

<ApiBox name="Accounts.onEmailVerificationLink" />

### Complete Example: Custom Password Reset Flow

Here's how to implement password reset without `accounts-ui`:

```js
// client/accounts-hooks.js
import { Accounts } from 'meteor/accounts-base';

// Register at top level, NOT inside Meteor.startup()
let doneCallback;

Accounts.onResetPasswordLink((token, done) => {
  // Store token and done callback for your UI
  Session.set('resetPasswordToken', token);
  doneCallback = done;

  // Show your password reset form
  // The login process is suspended until done() is called
});

// In your password reset form submit handler:
function submitNewPassword(newPassword) {
  const token = Session.get('resetPasswordToken');

  Accounts.resetPassword(token, newPassword, (error) => {
    if (error) {
      alert('Reset failed: ' + error.reason);
    } else {
      Session.set('resetPasswordToken', null);
      doneCallback(); // Re-enables auto-login
    }
  });
}
```

### Customizing Email URLs 

<ApiBox name="Accounts.urls" />

`Accounts.urls` is a server-side object containing functions that generate URLs
for account emails. Override these to customize the URL format.

| Property | Signature | Description |
|----------|-----------|-------------|
| `resetPassword` | `(token, extraParams?) => string` | Password reset URL |
| `verifyEmail` | `(token, extraParams?) => string` | Email verification URL |
| `enrollAccount` | `(token, extraParams?) => string` | Account enrollment URL |
| `loginToken` | `(selector, token, extraParams?) => string` | Login token URL |

#### Async URL Generation

The URL methods can also return **Promises** that resolve to strings. This is useful when
URL generation requires asynchronous operations, such as:
- Looking up user data from the database
- Calling external services (e.g., URL shorteners)
- Generating signed URLs from cloud providers

The email-sending functions (`Accounts.sendResetPasswordEmail`, `Accounts.sendEnrollmentEmail`,
and `Accounts.sendVerificationEmail`) handle both synchronous and asynchronous URL methods
transparently.

**Example: Async URL with database lookup**

```js
// Server-side
import { Accounts } from 'meteor/accounts-base';
import { Meteor } from 'meteor/meteor';

Accounts.urls.resetPassword = async (token, extraParams) => {
  // Example: Look up user preference for custom domain
  const user = await Meteor.users.findOneAsync({ 'services.password.reset.token': token });
  const domain = user?.profile?.preferredDomain || Meteor.absoluteUrl();

  return `${domain}reset-password/${token}`;
};
```

**Example: Using a URL shortener service**

```js
// Server-side
Accounts.urls.verifyEmail = async (token) => {
  const longUrl = Meteor.absoluteUrl(`verify-email/${token}`);

  // Shorten the URL using an external service
  const shortUrl = await shortenUrl(longUrl);
  return shortUrl;
};
```

**Example: Using Clean URLs Instead of Hash Fragments**

If your router doesn't handle hash fragments well, you can override `Accounts.urls`
to use clean URLs:

```js
// Server-side
import { Accounts } from 'meteor/accounts-base';
import { Meteor } from 'meteor/meteor';

Accounts.urls.resetPassword = (token) => {
  return Meteor.absoluteUrl(`reset-password/${token}`);
};

Accounts.urls.verifyEmail = (token) => {
  return Meteor.absoluteUrl(`verify-email/${token}`);
};

Accounts.urls.enrollAccount = (token) => {
  return Meteor.absoluteUrl(`enroll-account/${token}`);
};
```

**Important:** When using clean URLs (without `#/`), the built-in
`Accounts.onResetPasswordLink`, `Accounts.onEnrollmentLink`, and
`Accounts.onEmailVerificationLink` callbacks won't work automatically.
Handle tokens in your router instead:

```js
// Example with a router
Router.route('/reset-password/:token', function() {
  const token = this.params.token;
  // Show password reset UI, call Accounts.resetPassword(token, newPassword)
});
```

### Router Integration

You have three options when integrating with client-side routers:

1. **Keep default hash URLs** - Works out of the box
   with `Accounts.on*Link` callbacks. No router configuration needed.

2. **Override `Accounts.urls` for clean URLs** - More "modern" looking URLs,
   but requires handling tokens in your router.

3. **Use hashbang mode** - Some routers support `#!/` routes. Configure your
   router accordingly and update `Accounts.urls` to use `#!/` instead of `#/`.

<ApiBox name="Accounts.emailTemplates" />

This is an `Object` with several fields that are used to generate text/html
for the emails sent by `sendResetPasswordEmail`, `sendEnrollmentEmail`,
and `sendVerificationEmail`.

Set the fields of the object by assigning to them:

- `from`: (**required**) A `String` with an [RFC5322](http://tools.ietf.org/html/rfc5322) From
  address. By default, the email is sent from `no-reply@example.com`. **If you
  want e-mails to send correctly, this should be changed to your own domain
  as most e-mail providers will reject mail sent from `example.com`.** Starting in Meteor 3.5, failing to configure a valid custom `from` address will result in a prominent server console warning to help prevent silent email failures in production.
- `siteName`: The public name of your application. Defaults to the DNS name of
  the application (eg: `awesome.meteor.com`).
- `headers`: An `Object` for custom email headers as described in
  [`Email.send`](./email.md#Email-send).
- `resetPassword`: An `Object` with the fields:
- `from`: A `Function` used to override the `from` address defined
  by the `emailTemplates.from` field.
- `subject`: A `Function` that takes a user object and returns
  a `String` for the subject line of a reset password email.
- `text`: An optional `Function` that takes a user object and a url, and
  returns the body text for a reset password email.
- `html`: An optional `Function` that takes a user object and a
  url, and returns the body html for a reset password email.

- `enrollAccount`: Same as `resetPassword`, but for initial password setup for
  new accounts.
- `verifyEmail`: Same as `resetPassword`, but for verifying the users email
  address.

Example:


```js


import { Accounts } from "meteor/accounts-base";

Accounts.emailTemplates.siteName = "AwesomeSite";
Accounts.emailTemplates.from = "AwesomeSite Admin <accounts@example.com>";

Accounts.emailTemplates.enrollAccount.subject = (user) => {
  return `Welcome to Awesome Town, ${user.profile.name}`;
};

Accounts.emailTemplates.enrollAccount.text = (user, url) => {
  return (
    "You have been selected to participate in building a better future!" +
    " To activate your account, simply click the link below:\n\n" +
    url
  );
};

Accounts.emailTemplates.resetPassword.from = () => {
  // Overrides the value set in `Accounts.emailTemplates.from` when resetting
  // passwords.
  return "AwesomeSite Password Reset <no-reply@example.com>";
};
Accounts.emailTemplates.verifyEmail = {
  subject() {
    return "Activate your account now!";
  },
  text(user, url) {
    return `Hey ${user}! Verify your e-mail by following this link: ${url}`;
  },
};
```

<h3 id="enabling-2fa">Enable 2FA for this package</h3>

You can add 2FA to your login flow by
using the package [accounts-2fa](../packages/accounts-2fa.md).
You can find an example showing how this would look like [here](../packages/accounts-2fa.md#working-with-accounts-password).

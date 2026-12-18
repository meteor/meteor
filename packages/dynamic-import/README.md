This package implements the `Module.prototype.dynamicImport(id)` runtime
API needed for fetching modules dynamically from the server, so that those
modules don't have to be included in the initial JavaScript bundle.

With this package installed, supporting the [dynamic `import(...)`
proposal](https://github.com/tc39/proposal-dynamic-import) is as easy as
compiling `import(...)` to `module.dynamicImport(...)`.

Any version of a module that has been fetched previously will be
permanently cached and should never need to be fetched again by the same
client, even after the window is closed or the browser is restarted.

Meteor 1.5 is necessary for this package to work properly.

## Authorizing server fetches

Server packages can register `onBeforeFetch(callback)` from
`meteor/dynamic-import`. Meteor calls the callback with
`(request, response, { moduleIds, platform })` after validating the request
and before reading any module in the batch, including reads from the server
cache. `moduleIds` contains slash-prefixed paths with the same package name
normalization as the module lookup. `platform` comes from Meteor's request
routing. Fetches for the server platform require its server import key.

Callbacks run in registration order and may be asynchronous. End the
response to stop the fetch, or return to let Meteor continue. A callback
failure stops the fetch and returns a server error if it can still send one.
Call `stop()` on the registration to remove the callback.

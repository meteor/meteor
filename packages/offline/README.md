# offline

Keeps two things on the device, in IndexedDB, so a web app keeps working across
reloads and offline periods: a copy of the documents your publications sent, for
the collections you list, and the calls to the Methods you list, until the
server has answered them.

```js
import { Offline } from 'meteor/offline';
import { Links } from '/imports/api/links/links.js';

Offline.start({ collections: [Links], methods: ['links.insert'], subscriptions: ['links'] });
```

Call `start` once, at client startup, before subscribing. It holds the
connection back, loads the copy into Minimongo, re-issues the recorded calls and
then lets the connection through, so the first data from the server replaces the
copy in one batch, exactly as a reconnection does. The server stays the source
of truth: nothing is fetched beyond what your publications already send, and
there is no sync query.

The copy and the recorded calls are stored as EJSON: dates, binaries,
`ObjectID`s and the types the app registers with `EJSON.addType` come back as
they were. Register such a type before `Offline.start`, which loads the copy.

The copy follows the subscriptions of the session. On the first data from the
server, the documents the current subscriptions do not publish leave Minimongo
and the copy, as on any reconnection: to keep a set of documents on the device,
keep its subscription active for the whole session rather than tied to a route.
A subscription to a publication listed in `subscriptions`, made while the
connection is down, is ready as soon as the copy is in Minimongo, as long as the
copy holds documents, and stays ready once the server's data has replaced the
copy; on a first start, with nothing on the device, it waits for the server as
usual. The subscriptions to the other publications always wait for the server:
their data is not in the copy. Without a listed subscription when the
connection is up, the copy is replaced without waiting for any subscription and
its documents come back with their subscriptions; in development, the package
logs a note in the console shortly after connecting.

A listed publication must always become ready: return a cursor or `[]`, or call
`this.ready()`, `this.stop()` or `this.error()`, never a bare `return` (write
`if (!this.userId) return this.ready();`). After a reconnection, DDP holds back
every data message, and so the callback of every Method, until the server has
answered the subscriptions that were ready. The subscriptions made ready from
the copy are waited for at least `readyTimeout` milliseconds (30 seconds by
default) once they are all that holds the data back: then the copy is replaced
without their documents, they are not ready until the server says so, the
package logs the publications' names, and until the page reloads those
publications with the same arguments are no longer ready from the copy.
`Infinity` waits forever.

A recorded call goes through Meteor as usual: its stub writes the optimistic
document, Meteor keeps the call in its own queue while the connection is down
and sends it on reconnect. The record only has to survive a page reload: it is
written when the call is made and removed when the server answers. A rejected
call stays in the record with the server's error, the stub's writes are
reverted by Meteor as for any failed call, and the app is told.

```js
Offline.on('method.failed', ({ name, error }) => notify(`${name}: ${error.reason || error.message}`));
const waiting = await Offline.pending(); // [{ id, name, args, queuedAt, status: 'pending' }]
const rejected = await Offline.failed(); // same, with status: 'failed' and error
await Offline.drop(id);                  // forget one record
await Offline.clear();                   // empty the current user's copy
```

Events: `method.queued`, `method.done`, `method.failed`, `method.dropped` and
`ready` (the copy is loaded; `userId`, `calls` and `documents` carry the user
and counts).

The copy belongs to one user: a database per `Meteor.userId()`, deleted when
that user logs out or another one logs in. A session the server refuses when
the app comes back (an expired token, or a password changed on another device)
is a logout: the copy is deleted with the recorded calls, and the calls already
handed to Meteor are sent without a user. Nothing that was not published to
the user is ever kept.

Listed Methods must be idempotent. Meteor re-sends a call that was sent but
never answered, and so does this package after a reload: generate the `_id` on
the client and insert only if absent, prefer `$set` to `$inc`.

```js
import { check } from 'meteor/check';

Meteor.methods({
  async 'links.insert'(link) {
    check(link, { _id: String, title: String, url: String });
    const { _id, title, url } = link;
    await Links.upsertAsync({ _id }, { $setOnInsert: { title, url, createdAt: new Date() } });
  },
});
```

Limits of this version: documents only, not files; one tab replays the
recorded calls, two tabs of the same app replay them twice; `wait` and the
other `Meteor.apply` options are not kept for the replay; `drop` forgets a
record but does not cancel a call this page already handed to Meteor, which is
still sent on reconnect; the copy lives in IndexedDB under the browser's storage
quota and without encryption, so keep sensitive data off shared devices.

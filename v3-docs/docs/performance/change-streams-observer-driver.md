# Change Streams Observer Driver

Meteor ships a Change Streams–based observe driver that can deliver realtime updates without oplog tailing. It hooks directly into MongoDB Change Streams to watch collection activity and push mutations to clients.

::: warning
Before moving production traffic to Change Streams, validate that your MongoDB deployment and queries are a good fit and benchmark under realistic load. Change Streams can reduce operational friction where oplog tailing is unavailable, but they can also increase work on busy collections if your selectors are broad.
:::

## Requirements and Limitations

- MongoDB 6.0.9+ or 7+ on a replica set or sharded cluster whose `ping` replies include `operationTime` (Change Streams are not available on standalone deployments, and some shared tiers omit `operationTime`).
- Works only for unordered observers. Publications that rely on ordered callbacks (`addedBefore`, `movedBefore`) will keep using another driver.
- Selectors must compile with `Minimongo.Matcher`. Unsupported selectors fall back to the next configured driver.
- Cursors with `skip` or `limit`, projections Minimongo cannot apply, or `$where`/`$near` selectors are handed to the next configured driver. Live change events are re-matched locally by Minimongo, which cannot evaluate `$where`/`$near` the way MongoDB does; oplog tailing declines those selectors for the same reason.
- If Change Streams are unavailable, Meteor automatically moves to the next driver in your configured order.
- Meteor opens one change stream per observed collection, and each one keeps a MongoDB connection while it waits for events. These connections come from a second client, so they never hold up queries. That client uses the same pool options as queries and closes once no collection is observed. When more collections are observed than its `maxPoolSize` (100 by default), some change events arrive up to about a second late. Raise `changeStream.maxPoolSize` (below) for those apps, and size your MongoDB connection limit to match.

## Large Change Events

The driver uses `$changeStreamSplitLargeEvent` to receive events larger than
MongoDB's 16 MB BSON limit. It reassembles all fragments before notifying
observers or releasing write fences. If the cursor reconnects between fragments,
it keeps the partial event and resumes after the last received fragment.

Non-resumable errors, such as lost change-stream history, still reopen the stream
and resynchronize observers against the collection. Write fences wait for that
reconciliation to finish. A residual `BSONObjectTooLarge` error that cannot be
resolved by splitting uses this same recovery path.

## Choosing the Reactivity Driver Order

Starting in Meteor 3.5, Change Streams are enabled by default — you do **not** need to configure `settings.json` to turn them on. Meteor picks the first available driver from the order `changeStreams`, then `oplog`, then `polling` (long polling), automatically falling back to the next entry when the current one is unavailable.

You only need to configure the reactivity order if you want to **override** this default — for example, to force `oplog` ahead of (or instead of) Change Streams:

- Environment variable: `METEOR_REACTIVITY_ORDER=oplog,polling`
- Settings file:

```json
{
  "packages": {
    "mongo": {
      "reactivity": ["oplog", "polling"]
    }
  }
}
```

Tips:
- Put `oplog` first if your application relies extensively on ordered observers or you experience performance degradation with change streams on heavily mutated collections.
- Remove `changeStreams` from the list if you want to disable it.
- Valid entries are `changeStreams`, `oplog`, and `polling` (alias long polling).

## Change Stream Driver Settings

Optional tuning is available via `Meteor.settings`:

```json
{
  "packages": {
    "mongo": {
      "changeStream": {
        "delay": { "error": 100, "close": 100 },
        "waitUntilCaughtUpTimeoutMs": 1000,
        "maxPoolSize": 100
      }
    }
  }
}
```

- `delay.error`: Milliseconds to wait before restarting the stream after an error (default: `100`).
- `delay.close`: Milliseconds to wait before restarting after an unexpected close (default: `100`).
- `waitUntilCaughtUpTimeoutMs`: Upper bound for waiting until the stream catches up to the server's current operation time when coordinating with DDP fences (default: `1000`).
  - If this timeout elapses, the driver stops waiting and lets the fence continue; the change stream will catch up later, so data is not lost, but clients can temporarily miss read-your-writes (a publication may become ready before the client's own writes appear).
- `maxPoolSize`: Most connections change streams may use, separate from the query pool (default: the query pool's `maxPoolSize`). Each observed collection needs one. `0` removes the limit.

## Performance Comparison

- **Change Streams**: The default in Meteor 3.5+. Offloads the work of determining what changed entirely to the MongoDB server. It is extremely efficient for targeted queries but may cause high overhead on the MongoDB cluster if you have broad selectors or highly mutated collections.
- **Oplog Tailing**: The legacy default. Meteor tails the entire MongoDB oplog and filters changes in the Node.js process. This shifts load from the database to the Meteor app server, which can be beneficial if your MongoDB cluster is under heavy load, but requires oplog tailing permissions and scales poorly with a very high volume of writes across the database.
- **Polling**: The fallback mechanism. Periodically reruns the queries to compare differences. It is very resource-intensive for both the Meteor app and the database and thus discouraged for real-time reactivity except when neither Change Streams nor Oplog tailing are available.

## Troubleshooting

- **No Replica Set**: Change Streams require a replica set or sharded cluster. If you're running MongoDB standalone, it will fall back to `oplog` or `polling`. Ensure your development environment sets up a replica set.
- **No `operationTime`**: if the server's `ping` reply has no `operationTime` (reported on MongoDB Atlas Flex and Free), Meteor logs `Change Streams unavailable` once and uses the next configured driver. Check with `(await MongoInternals.defaultRemoteCollectionDriver().mongo.db.command({ ping: 1 })).operationTime` in `meteor shell`.
- **Unsupported Selectors**: If your selector includes operators that Minimongo's Matcher cannot compile natively, the observer drops to the next configured fallback. Simplify complex queries to maximize Change Stream compatibility.
- **Performance Degradation**: If you see high CPU usage on your MongoDB cluster after switching to Change Streams, you may have publications with very broad filters. Use narrowed selectors, indexes, or revert to `oplog` for those specific collections.

# Change Streams Observer Driver

Meteor ships a Change Streams–based observe driver that can deliver realtime updates without oplog tailing. It hooks directly into MongoDB Change Streams to watch collection activity and push mutations to clients.

::: warning
Before moving production traffic to Change Streams, validate that your MongoDB deployment and queries are a good fit and benchmark under realistic load. Change Streams can reduce operational friction where oplog tailing is unavailable, but they can also increase work on busy collections if your selectors are broad.
:::

## Requirements and Limitations

- MongoDB 6.0.9+ or 7+ on a replica set or sharded cluster whose `hello` replies include `operationTime` (Change Streams are not available on standalone deployments).
- Works only for unordered observers. Publications that rely on ordered callbacks (`addedBefore`, `movedBefore`) will keep using another driver.
- Selectors must compile with `Minimongo.Matcher`. Unsupported selectors fall back to the next configured driver.
- Cursors with `skip` or `limit`, projections Minimongo cannot apply, or `$where`/`$near` selectors are handed to the next configured driver. Live change events are re-matched locally by Minimongo, which cannot evaluate `$where`/`$near` the way MongoDB does; oplog tailing declines those selectors for the same reason.
- If Change Streams are unavailable, Meteor automatically moves to the next driver in your configured order.
- Observers of the same collection share one change stream. Each stream uses a connection while it waits for events. If more collections are observed than the stream pool can serve at once, events can queue for several seconds.

## Connection pools

Meteor opens a separate MongoDB client for change streams when the first stream starts. This keeps streams from occupying query connections. Both pools count toward the server's connection limit. For example, with `packages.mongo.options.maxPoolSize` set to `12` and `packages.mongo.changeStream.maxPoolSize` set to `4`, each Meteor process can use up to 16 pooled connections per server, plus monitoring connections.

When an app stops watching some collections, the driver can release idle connections while the remaining streams keep running. The stream pool uses `minPoolSize: 0` and inherits a positive `maxIdleTimeMS` from the MongoDB connection string or driver options. If you omit the timeout or set it to `0`, the stream pool uses 2,000 ms. The query pool keeps its own settings. Meteor closes the stream client when the last stream stops.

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
        "waitUntilCaughtUpWarnMs": 10000,
        "maxPoolSize": 100
      }
    }
  }
}
```

- `delay.error`: Milliseconds to wait before restarting the stream after an error (default: `100`).
- `delay.close`: Milliseconds to wait before restarting after an unexpected close (default: `100`).
- `waitUntilCaughtUpWarnMs` sets how often Meteor logs a warning while a DDP write fence waits for a stream to deliver a write. The default is 10,000 ms. The fence keeps waiting after each warning.
- `maxPoolSize` limits the stream pool independently of the query pool. Omit it to inherit the query pool's maximum (100 by default). Set it to `0` to remove the stream pool limit.

## Performance Comparison

- **Change Streams**: The default in Meteor 3.5+. Offloads the work of determining what changed entirely to the MongoDB server. It is extremely efficient for targeted queries but may cause high overhead on the MongoDB cluster if you have broad selectors or highly mutated collections.
- **Oplog Tailing**: The legacy default. Meteor tails the entire MongoDB oplog and filters changes in the Node.js process. This shifts load from the database to the Meteor app server, which can be beneficial if your MongoDB cluster is under heavy load, but requires oplog tailing permissions and scales poorly with a very high volume of writes across the database.
- **Polling**: The fallback mechanism. Periodically reruns the queries to compare differences. It is very resource-intensive for both the Meteor app and the database and thus discouraged for real-time reactivity except when neither Change Streams nor Oplog tailing are available.

## Troubleshooting

- **No Replica Set**: Change Streams require a replica set or sharded cluster. If you're running MongoDB standalone, it will fall back to `oplog` or `polling`. Ensure your development environment sets up a replica set.
- **No `operationTime`**: if the server's `hello` reply has no `operationTime`, Meteor logs `Change Streams unavailable` once and uses the next configured driver. Check with `(await MongoInternals.defaultRemoteCollectionDriver().mongo.db.command({ hello: 1 })).operationTime` in `meteor shell`.
- **Unsupported Selectors**: If your selector includes operators that Minimongo's Matcher cannot compile natively, the observer drops to the next configured fallback. Simplify complex queries to maximize Change Stream compatibility.
- **Performance Degradation**: If you see high CPU usage on your MongoDB cluster after switching to Change Streams, you may have publications with very broad filters. Use narrowed selectors, indexes, or revert to `oplog` for those specific collections.

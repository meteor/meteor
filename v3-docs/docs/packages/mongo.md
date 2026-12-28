# mongo

Advanced MongoDB features available in Meteor's `mongo` package.

## MongoDB Collation {#collation}

Collation allows locale-aware string comparison for queries and sorting. Use it when you need case-insensitive search, accent-insensitive matching, or language-specific sort order — without resorting to duplicate lowercase fields or slow regex tricks.

### Installation

Collation is built into the `mongo` package, which is included by default in every Meteor app. No additional packages are required.

### Basic example

```js
import { Mongo } from 'meteor/mongo';

const Books = new Mongo.Collection('books');

// Case-insensitive search for "meteor" — matches "Meteor", "METEOR", etc.
Books.find(
  { title: 'meteor' },
  { collation: { locale: 'en', strength: 2 } }
);
```

The `strength` option controls how strictly strings are compared:

| `strength` | Ignores | Example match |
|------------|---------|---------------|
| `1` | Case and accents | `cafe` = `Café` |
| `2` | Case only | `meteor` = `Meteor`, but `cafe` ≠ `Café` |
| `3` (default) | Nothing | `meteor` ≠ `Meteor` |

### Case-insensitive sort

```js
Books.find(
  {},
  {
    sort: { title: 1 },
    collation: { locale: 'en', strength: 2 },
  }
);
```

Without collation, uppercase letters sort before lowercase in most locales. With `strength: 2` the sort order follows natural alphabetical order regardless of case.

### Server-side and client-side consistency

Collation works on both the server (MongoDB) and the client (Minimongo via `Intl.Collator`). This means:

- Optimistic UI updates apply the same collation rules as the server query.
- The local minimongo cache and the server result set match — no "looks right offline, wrong after sync" bugs.

### Supported options

| Option | Type | Description |
|--------|------|-------------|
| `locale` | string | ICU locale tag, e.g. `'en'`, `'pt'`, `'de'` |
| `strength` | 1–3 | Comparison level (see table above) |
| `caseLevel` | boolean | When `strength` is `1`, also distinguish case |
| `caseFirst` | `'upper'` \| `'lower'` \| `'off'` | Which case sorts first |
| `numericOrdering` | boolean | Sort `"10"` after `"9"` instead of after `"1"` |

### Performance: back collation queries with a collation-aware index

A regular index does **not** accelerate collation queries — the collation must match the index definition:

```js
// Server startup
Books.rawCollection().createIndex(
  { title: 1 },
  { collation: { locale: 'en', strength: 2 } }
);
```

Once the index is in place, `find()` calls with the same collation use the index and avoid full collection scans. Without a matching index, MongoDB falls back to a collection scan for every collation query.

:::tip
Collation queries do not fall back to polling for reactivity. They work correctly with both the oplog and change stream observe drivers.
:::

### Full API reference

See [`Mongo.Collection#find`](/api/collections#Mongo-Collection-find) in the API reference for the complete list of `collation` options.

## Upgrading to the MongoDB Node.js driver 7

Meteor 3.6.4 uses the MongoDB Node.js driver 6.16.0 by default. The Meteor 3.6.5 beta updates it to 7.10.0 to address the [SRV discovery](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c) and [client timeout](https://github.com/advisories/GHSA-77w5-j825-v4qm) advisories.

Before upgrading, check the MongoDB Server versions behind `MONGO_URL` and, if configured, `MONGO_OPLOG_URL`. Driver 7.10.0 requires MongoDB Server 4.4 or later and Node.js 20.19.0 or later. The Node.js runtime bundled with Meteor meets the driver requirement.

The driver ignores `timeoutMS` and `timeoutMode`. Configure the relevant stage timeouts, such as `serverSelectionTimeoutMS`, `waitQueueTimeoutMS`, `socketTimeoutMS`, or `maxTimeMS` for server execution. Check the upgrade guide if your app uses `rawCollection()`, `rawDatabase()`, BSON types from a separate npm dependency, AWS authentication, or client-side encryption. [MongoDB driver upgrade guide](https://www.mongodb.com/docs/drivers/node/current/reference/upgrade/)

### If you need to stay on an older driver

- For MongoDB Server 3.6 or 4.0, run `meteor add npm-mongo-legacy@=6.9.0` to keep using driver 6.9.0.
- For MongoDB Server 4.2 or later, run `meteor add npm-mongo-legacy@=7.0.0` to use driver 6.22.0. This version requires standard `mongodb://` connection strings and ignores `timeoutMS` and `timeoutMode`.

Starting with the Meteor 3.6.5 beta, `npm-mongo-legacy` can appear before or after `mongo` in `.meteor/packages`. Check the driver your server is using with `MongoInternals.NpmModules.mongodb.version` from `meteor/mongo`. If your app imports its own `MongoClient` from npm, check that dependency separately.

## MongoDB driver advisory workarounds

- If you use SRV with an affected driver, including 6.9.0, use the provider's standard `mongodb://` connection string with its list of hosts, TLS settings, authentication, and replica set options. Update `MONGO_URL`, `MONGO_OPLOG_URL` if you use it, and any separate clients using SRV. [SRV advisory](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c) · [Atlas instructions](https://www.mongodb.com/docs/atlas/troubleshoot-connection/)
- If your driver version is affected by the timeout advisory, remove `timeoutMS` wherever you set it. Check connection strings, `Mongo.setConnectionOptions()`, `settings.packages.mongo.options`, and any native driver options passed to clients, databases, collections, or operations. Use stage-specific timeouts such as `serverSelectionTimeoutMS`, `socketTimeoutMS` or `maxTimeMS` where needed. [Timeout advisory](https://github.com/advisories/GHSA-77w5-j825-v4qm)

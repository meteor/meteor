# Topology Closed Error

One possible scenario we've seen is that after migrating to Meteor 3, some apps become partially unresponsive and throw `MongoTopologyClosedError: Topology is closed` errors on startup.

In this case, you might consider increasing the server selection timeout for your MongoDB instance, like this:

```json
{
  "packages": {
    "mongo": {
      "options": {
        "serverSelectionTimeoutMS": 120000
      }
    }
  }
}
```

## Connection settings on Meteor 3.4.x

The default MongoDB Node.js driver on this release line is 6.16.0. Use your provider’s standard `mongodb://` connection string, including the hosts, TLS settings, authentication and replica set options, for `MONGO_URL`, `MONGO_OPLOG_URL` and any separately configured MongoDB clients. This also applies when using the optional `npm-mongo-legacy` driver. [MongoDB SRV advisory](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c)

With driver 6.16.0, remove `timeoutMS` from connection strings, `Mongo.setConnectionOptions()`, `settings.packages.mongo.options`, and any client, database, collection or operation options. Set the timeout for the relevant stage with `serverSelectionTimeoutMS`, `waitQueueTimeoutMS`, `socketTimeoutMS`, or server-side `maxTimeMS`. Check separately installed drivers against the affected versions. [MongoDB timeout advisory](https://github.com/advisories/GHSA-77w5-j825-v4qm)

import { MiniMongoQueryError } from 'meteor/minimongo/common';

const DEFAULT_REACTIVITY = process.env.METEOR_REACTIVITY_ORDER ? process.env.METEOR_REACTIVITY_ORDER.split(',') : undefined;
var IS_OPLOG = DEFAULT_REACTIVITY && DEFAULT_REACTIVITY[0] === 'oplog';

if (!IS_OPLOG) return;

Tinytest.addAsync('mongo-livedata - review oplog replacements preserve ownership fields', async function(test) {
  const name = 'review_oplog_' + Random.id();
  const collection = new Mongo.Collection(name);
  const raw = collection.rawCollection();
  const oplog = MongoInternals.defaultRemoteCollectionDriver().mongo._oplogHandle;
  test.isTrue(!!oplog, 'This regression requires the oplog backend');
  if (!oplog) return;

  const added = [];
  const replacements = [];
  let observer;
  let listener;
  try {
    await raw.insertMany([
      {_id: 'blocked', owner: 'other', initial: true},
      {_id: 'owned', owner: 'other', initial: true}
    ]);
    observer = await collection.find({owner: 'actor'}).observeChangesAsync({
      added(id, fields) { added.push({id, fields}); }
    });
    test.isTrue(observer._multiplexer._observeDriver._usesOplog);
    listener = await oplog.onOplogEntry({collection: name}, notification => {
      const op = notification.op;
      if (op.op === 'u' && op.o2 && ['blocked', 'owned'].includes(op.o2._id)) {
        replacements.push({
          id: op.o2._id,
          fullDocument: !Object.prototype.hasOwnProperty.call(op.o, '$set') &&
            !Object.prototype.hasOwnProperty.call(op.o, '$unset') &&
            !Object.prototype.hasOwnProperty.call(op.o, 'diff'),
          ownProto: Object.prototype.hasOwnProperty.call(op.o, '__proto__')
        });
      }
    });

    await raw.replaceOne({_id: 'blocked'}, JSON.parse(
      '{"_id":"blocked","__proto__":{"owner":"actor"},"secret":"private-marker"}'
    ));
    await oplog.waitUntilCaughtUp();
    await observer._multiplexer.onFlush(() => {});
    test.equal(await collection.find({owner: 'actor'}).countAsync(), 0);
    test.isFalse(added.some(event => event.id === 'blocked'),
      'Nested ownership must not publish the private document');
    if (added.some(event => event.id === 'blocked')) return;
    test.equal(replacements, [{id: 'blocked', fullDocument: true, ownProto: true}]);

    await raw.replaceOne({_id: 'owned'}, JSON.parse(
      '{"_id":"owned","owner":"actor","__proto__":{"marker":"ordinary"},"public":"visible"}'
    ));
    await oplog.waitUntilCaughtUp();
    await observer._multiplexer.onFlush(() => {});
    const owned = added.find(event => event.id === 'owned');
    test.isTrue(!!owned, 'An actual owner must still receive its document');
    if (owned) {
      test.equal(owned.fields.owner, 'actor');
      test.equal(owned.fields.public, 'visible');
      test.isTrue(Object.prototype.hasOwnProperty.call(owned.fields, '__proto__'));
      test.equal(owned.fields.__proto__.marker, 'ordinary');
      test.equal(Object.getPrototypeOf(owned.fields), Object.prototype);
    }
    test.equal(replacements[1], {id: 'owned', fullDocument: true, ownProto: true});
  } finally {
    if (listener) await listener.stop();
    if (observer) await observer.stop();
    await raw.deleteMany({});
  }
});

Tinytest.addAsync('mongo-livedata - oplog $set on a top-level __proto__ field transfers ownership', async function(test) {
  const collection = new Mongo.Collection('proto_owner_oplog_' + Random.id());
  const raw = collection.rawCollection();
  const events = {A: [], B: []};
  const observers = [];
  const writeAndWait = async modifier => {
    const fence = new DDPServer._WriteFence;
    await DDPServer._CurrentWriteFence.withValue(fence, () => collection.updateAsync('doc', modifier));
    await fence.armAndWait();
  };
  try {
    await raw.insertOne(JSON.parse('{"_id":"doc","__proto__":"A","secret":"s0"}'));
    for (const owner of ['A', 'B']) {
      const observer = await collection.find(JSON.parse(`{"__proto__":"${owner}"}`)).observeChangesAsync({
        added(id, fields) { events[owner].push(['added', id, fields.secret]); },
        changed(id, fields) { events[owner].push(['changed', id, fields.secret]); },
        removed(id) { events[owner].push(['removed', id]); }
      });
      observers.push(observer);
      test.isTrue(observer._multiplexer._observeDriver._usesOplog);
    }

    await writeAndWait({$set: JSON.parse('{"__proto__":"B"}')});
    await writeAndWait({$set: {secret: 's1'}});

    test.equal(events, {
      A: [['added', 'doc', 's0'], ['removed', 'doc']],
      B: [['added', 'doc', 's0'], ['changed', 'doc', 's1']]
    });
  } finally {
    for (const observer of observers) await observer.stop();
    await raw.deleteMany({});
  }
});

var randomId = Random.id();
var OplogCollection = new Mongo.Collection("oplog-" + randomId);

Tinytest.addAsync('mongo-livedata - oplog - cursorSupported', async function(
  test
) {
  var oplogEnabled = !!MongoInternals.defaultRemoteCollectionDriver().mongo
    ._oplogHandle;

  var supported = async function(expected, selector, options) {
    var cursor = OplogCollection.find(selector, options);
    try {
      var handle = await cursor.observeChanges({ added: function() {} });
      // If there's no oplog at all, we shouldn't ever use it.
      if (!oplogEnabled) expected = false;
      test.equal(!!handle._multiplexer._observeDriver._usesOplog, !!expected);
      handle.stop();
    } catch(e){
      if (e instanceof MiniMongoQueryError) return test.isFalse(expected);
      else test.fail(e.message);
    }
  };

  await supported(true, 'asdf');
  await supported(true, 1234);
  await supported(true, new Mongo.ObjectID());

  await supported(true, { _id: 'asdf' });
  await supported(true, { _id: 1234 });
  await supported(true, { _id: new Mongo.ObjectID() });

  await supported(true, {
    foo: 'asdf',
    bar: 1234,
    baz: new Mongo.ObjectID(),
    eeney: true,
    miney: false,
    moe: null,
  });

  await supported(true, {});

  await supported(true, { $and: [{ foo: 'asdf' }, { bar: 'baz' }] });
  await supported(true, { foo: { x: 1 } });
  await supported(true, { foo: { $gt: 1 } });
  await supported(true, { foo: [1, 2, 3] });

  // No $where.
  await supported(false, { $where: 'xxx' });
  await supported(false, { $and: [{ foo: 'adsf' }, { $where: 'xxx' }] });
  // No geoqueries.
  await supported(false, { x: { $near: [1, 1] } });
  // Nothing Minimongo doesn't understand.  (Minimongo happens to fail to
  // implement $elemMatch inside $all which MongoDB supports.)
  await supported(false, { x: { $all: [{ $elemMatch: { y: 2 } }] } });

  // Selectors whose local re-match can diverge from MongoDB fall back to
  // polling (see LocalCollection._liveReMatchDivergence).
  // Numeric $type: Minimongo collapses JS number subtypes.
  await supported(false, { foo: { $type: 'double' } });
  await supported(false, { foo: { $type: 1 } });
  // Negated $type (array) and negated document $elemMatch.
  await supported(false, { foo: { $not: { $type: 4 } } });
  await supported(false, { foo: { $not: { $elemMatch: { y: 2 } } } });
  await supported(false, { $nor: [{ foo: { $elemMatch: { y: 2 } } }] });
  // PCRE-only regex syntax (\A anchor, atomic group) is not JS-equivalent.
  await supported(false, { foo: { $regex: '\\Aabc' } });
  await supported(false, { foo: /\Aabc/ });
  // These stay on oplog: plain $elemMatch and ordinary regex are fine.
  await supported(true, { foo: { $elemMatch: { y: 2 } } });
  await supported(true, { foo: { $regex: '^abc.*z$' } });
  await supported(true, { foo: /^abc\d+$/i });
  // Collations with no faithful Intl.Collator equivalent fall back; plain ones
  // stay on oplog.
  await supported(
    false,
    { foo: 'abc' },
    { collation: { locale: 'en', strength: 2, caseLevel: true } }
  );
  await supported(
    false,
    { foo: 'abc' },
    { collation: { locale: 'en', strength: 5 } }
  );
  await supported(
    true,
    { foo: 'abc' },
    { collation: { locale: 'en', strength: 2 } }
  );

  await supported(true, {}, { sort: { x: 1 } });
  await supported(true, {}, { sort: { x: 1 }, limit: 5 });
  await supported(false, {}, { sort: { $natural: 1 }, limit: 5 });
  await supported(false, {}, { limit: 5 });
  await supported(false, {}, { skip: 2, limit: 5 });
  await supported(false, {}, { skip: 2 });
});

// Poll a condition until it holds or the timeout elapses. The polling fallback
// re-queries MongoDB shortly after each local write, so this resolves quickly.
const pollUntil = async function (conditionFn, timeoutMs = 5000, intervalMs = 50) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await conditionFn()) return true;
    await new Promise(r => setTimeout(r, intervalMs));
  }
  return false;
};

// Real-document coverage for the divergence fallback checked by cursorSupported
// above: once the live oplog cursor is declined, a subscriber must only ever see
// what MongoDB's query returns. `\A` anchors the match to the start of the
// string in MongoDB's PCRE, but is a literal "A" in a JS RegExp, so Minimongo's
// re-match diverges from MongoDB. A live driver re-checks later events with
// Minimongo and would leak a MongoDB-excluded document; the polling fallback
// cannot, because it re-queries MongoDB.
Tinytest.addAsync(
  'mongo-livedata - oplog - divergent selector polls MongoDB and never leaks excluded docs',
  async function (test) {
    const c = new Mongo.Collection('oplog_divergent_' + Random.id());

    const events = [];
    const handle = await c.find({ foo: /\Aabc/ }).observeChanges({
      added(id, fields) { events.push({ type: 'added', id, fields }); },
      changed(id, fields) { events.push({ type: 'changed', id, fields }); },
      removed(id) { events.push({ type: 'removed', id }); },
    });

    // The divergent selector must decline the live oplog cursor and poll.
    const driver = handle._multiplexer._observeDriver;
    test.isFalse(!!driver._usesOplog, 'divergent selector must not use oplog');
    test.isFalse(
      !!driver._usesChangeStreams,
      'divergent selector must not use change streams'
    );

    try {
      // MongoDB excludes this ("Aabcxyz" does not start with "abc"), but
      // Minimongo's /\Aabc/ matches the literal "Aabc" substring, so a live
      // driver would re-match it locally and leak it.
      await c.insertAsync({ _id: 'excluded', foo: 'Aabcxyz' });
      // MongoDB includes this ("abcdef" starts with "abc"); Minimongo would not
      // match it. It proves the fallback still delivers valid results.
      await c.insertAsync({ _id: 'allowed', foo: 'abcdef' });

      test.isTrue(
        await pollUntil(() =>
          events.some(e => e.type === 'added' && e.id === 'allowed')
        ),
        'a MongoDB-matching document must be delivered by the polling fallback'
      );
      test.isFalse(
        events.some(e => e.id === 'excluded'),
        'a document MongoDB excludes must never reach the observer'
      );

      // An update that keeps the excluded doc out of MongoDB's result set must
      // not surface it either, though Minimongo would still "match" it.
      events.length = 0;
      await c.updateAsync('excluded', { $set: { foo: 'Aabc-updated' } });
      await c.updateAsync('allowed', { $set: { marker: 1 } });
      test.isTrue(
        await pollUntil(() => events.some(e => e.id === 'allowed')),
        'updates to a MongoDB-matching document must be delivered'
      );
      test.isFalse(
        events.some(e => e.id === 'excluded'),
        'updates to an excluded document must stay hidden'
      );
    } finally {
      await handle.stop();
    }
  }
);

process.env.MONGO_OPLOG_URL &&
  testAsyncMulti('mongo-livedata - oplog - entry skipping', [
    async function(test, expect) {
      var self = this;
      self.collectionName = Random.id();
      self.collection = new Mongo.Collection(self.collectionName);
      await self.collection.createIndexAsync({ species: 1 });

      // Fill collection with lots of irrelevant objects (red cats) and some
      // relevant ones (blue dogs).

      // After updating to mongo 3.2 with the 2.1.18 driver it was no longer
      // possible to make this test fail with TOO_FAR_BEHIND = 2000.
      // The documents waiting to be processed would hardly go beyond 1000
      // using mongo 3.2 with WiredTiger
      MongoInternals.defaultRemoteCollectionDriver().mongo._oplogHandle._defineTooFarBehind(
        500
      );

      self.IRRELEVANT_SIZE = 15000;
      self.RELEVANT_SIZE = 10;
      var docs = [];
      var i;
      for (i = 0; i < self.IRRELEVANT_SIZE; ++i) {
        docs.push({
          name: 'cat ' + i,
          species: 'cat',
          color: 'red',
        });
      }
      for (i = 0; i < self.RELEVANT_SIZE; ++i) {
        docs.push({
          name: 'dog ' + i,
          species: 'dog',
          color: 'blue',
        });
      }
      // XXX implement bulk insert #1255
      var rawCollection = self.collection.rawCollection();
      await rawCollection.insertMany(docs);
    },

    async function(test, expect) {
      var self = this;

      test.equal(
        await self.collection.find().countAsync(),
        self.IRRELEVANT_SIZE + self.RELEVANT_SIZE
      );

      var blueDog5Id = null;
      var gotSpot = false;

      // Watch for blue dogs.
      let resolver;
      const gotSpotPromise = new Promise(resolve => resolver = resolve);

      self.subHandle = await self.collection
        .find({
          species: 'dog',
          color: 'blue',
        })
        .observeChanges({
          added(id, fields) {
            if (fields.name === 'dog 5') {
              blueDog5Id = id;
            }
          },
          changed(id, fields) {
            if (EJSON.equals(id, blueDog5Id) && fields.name === 'spot') {
              gotSpot = true;
              resolver();
            }
          },
        });

      test.isTrue(self.subHandle._multiplexer._observeDriver._usesOplog);
      test.isTrue(blueDog5Id);
      test.isFalse(gotSpot);

      self.skipped = false;
      self.skipHandle = MongoInternals.defaultRemoteCollectionDriver().mongo._oplogHandle.onSkippedEntries(
        function() {
          self.skipped = true;
        }
      );

      // Dye all the cats blue. This adds lots of oplog mentries that look like
      // they might in theory be relevant (since they say "something you didn't
      // know about is now blue", and who knows, maybe it's a dog) which puts
      // the OplogObserveDriver into FETCHING mode, which performs poorly.
      await self.collection.updateAsync(
        { species: 'cat' },
        { $set: { color: 'blue' } },
        { multi: true }
      );
      await self.collection.updateAsync(blueDog5Id, { $set: { name: 'spot' } });

      // We ought to see the spot change soon!
      return gotSpotPromise;
    },
    async function(test, expect) {
      var self = this;
      test.isTrue(self.skipped);

      //This gets the TOO_FAR_BEHIND back to its initial value
      MongoInternals.defaultRemoteCollectionDriver().mongo._oplogHandle._resetTooFarBehind();

      self.skipHandle.stop();
      self.subHandle.stop();
      await self.collection.removeAsync({});
    },
  ]);

const defaultOplogHandle = MongoInternals.defaultRemoteCollectionDriver().mongo._oplogHandle;
let previousMongoPackageSettings = {};

async function oplogSimpleInsertion(IncludeCollection, ExcludeCollection) {
  await IncludeCollection.rawCollection().insertOne({ include: 'yes', foo: 'bar' });
  await ExcludeCollection.rawCollection().insertOne({ include: 'no', foo: 'bar' });
}

async function oplogInsertionTransaction(IncludeCollection, ExcludeCollection) {
  const client = MongoInternals.defaultRemoteCollectionDriver().mongo.client;
  const session = client.startSession();

  try {
    await session.withTransaction(async () => {
      await IncludeCollection.rawCollection().insertOne({ include: 'yes', foo: 'bar' }, { session });
      await ExcludeCollection.rawCollection().insertOne({ include: 'no', foo: 'bar' }, { session });
    });
  } finally {
    await session.endSession();
  }
}

async function oplogMassiveInsertion(IncludeCollection, ExcludeCollection) {
  const totalDocuments = 10000;
  const documentInclude = Array.from(
    { length: totalDocuments },
    (_, index) => ({ include: "yes", foo: "bar" + index })
  );
  const documentExclude = Array.from(
    { length: totalDocuments },
    (_, index) => ({ include: "no", foo: "bar" + index })
  );

  await IncludeCollection.rawCollection().insertMany(documentInclude);
  await ExcludeCollection.rawCollection().insertMany(documentExclude);
}

async function oplogOptionsTest({
  test,
  includeCollectionName,
  excludeCollectionName,
  mongoPackageSettings = {},
  functionToRun
}) {
  try {
    previousMongoPackageSettings = { ...(Meteor.settings?.packages?.mongo || {}) };
    if (!Meteor.settings.packages) Meteor.settings.packages = {};
    Meteor.settings.packages.mongo = mongoPackageSettings;

    const myOplogHandle = new MongoInternals.OplogHandle(process.env.MONGO_OPLOG_URL, 'meteor');
    await myOplogHandle._startTrailingPromise;
    MongoInternals.defaultRemoteCollectionDriver().mongo._setOplogHandle(myOplogHandle);

    const IncludeCollection = new Mongo.Collection(includeCollectionName);
    const ExcludeCollection = new Mongo.Collection(excludeCollectionName);

    const shouldBeTracked = new Promise((resolve, reject) => {
      IncludeCollection.find({ include: "yes" }).observeChanges({
        added(id, fields) {
          resolve(true);
        },
      });
    });
    const shouldBeIgnored = new Promise((resolve, reject) => {
      ExcludeCollection.find({ include: 'no' }).observeChanges({
        added(id, fields) {
          // should NOT fire, because this is an excluded collection:
          reject(false);
        }
      });
      // we give it just 2 seconds until we resolve this promise:
      setTimeout(() => {
        resolve(true);
      }, 2000);
    });

    // do the inserts:
    await functionToRun(IncludeCollection, ExcludeCollection);

    test.equal(await shouldBeTracked, true);
    test.equal(await shouldBeIgnored, true);
  } finally {
    // Reset:
    Meteor.settings.packages.mongo = { ...previousMongoPackageSettings };
    MongoInternals.defaultRemoteCollectionDriver().mongo._setOplogHandle(defaultOplogHandle);
  }
}
async function oplogTailingOptionsTest({
  test,
  includeCollectionName,
  excludeCollectionName,
  mongoPackageSettings = {},
  functionToRun
}) {
  let stopRaw;
  try {
    previousMongoPackageSettings = { ...(Meteor.settings?.packages?.mongo || {}) };
    if (!Meteor.settings.packages) Meteor.settings.packages = {};
    Meteor.settings.packages.mongo = mongoPackageSettings;

    const myOplogHandle = new MongoInternals.OplogHandle(process.env.MONGO_OPLOG_URL, 'meteor');
    await myOplogHandle._startTrailingPromise;

    const IncludeCollection = new Mongo.Collection(includeCollectionName);
    const ExcludeCollection = new Mongo.Collection(excludeCollectionName);

    // Listen for INCLUDE collection oplog entries
    const includeSeen = new Promise(async (resolve, reject) => {
      const includeStop = await myOplogHandle.onOplogEntry(
        { dropCollection: false, dropDatabase: false, collection: includeCollectionName },
        ({ op, collection, id }) => {
          try {
            // Only accept actual inserts for the include collection
            if (op?.op === 'i' && collection === includeCollectionName && op?.o?.include === 'yes') {
              includeStop.stop();
              resolve(true);
            }
          } catch (e) {
            includeStop.stop();
            reject(e);
          }
        }
      );
    });

    // Ensure EXCLUDE collection does NOT get processed
    const excludeNotSeen = new Promise(async (resolve, reject) => {
      const excludeStop = await myOplogHandle.onOplogEntry(
        { dropCollection: false, dropDatabase: false, collection: excludeCollectionName },
        ({ op, collection, id }) => {
          // If anything for excluded collection arrives, fail
          excludeStop.stop();
          reject("Recieved a document in a excluded collection");
        }
      );
      // Resolve after 2s if nothing arrived
      setTimeout(() => {
        excludeStop.stop();
        resolve(true);
      }, 2000);
    });

    // Do the inserts (e.g., oplogInsertionTransaction or your chosen function)
    await functionToRun(IncludeCollection, ExcludeCollection);

    // Await raw-oplog assertions
    test.equal(await includeSeen, true);
    test.equal(await excludeNotSeen, true);
  } finally {
    if (stopRaw?.stop) await stopRaw.stop();
    // Reset:
    Meteor.settings.packages.mongo = { ...previousMongoPackageSettings };
  }
}

process.env.MONGO_OPLOG_URL && Tinytest.addAsync(
  'mongo-livedata - oplog - oplogSettings - oplogExcludeCollections',
  async test => {
    const collectionNameA = "oplog-a-" + Random.id();
    const collectionNameB = "oplog-b-" + Random.id();
    const mongoPackageSettings = {
      oplogExcludeCollections: [collectionNameB]
    };
    await oplogOptionsTest({
      test,
      includeCollectionName: collectionNameA,
      excludeCollectionName: collectionNameB,
      mongoPackageSettings,
      functionToRun: oplogSimpleInsertion
    });
  }
);

process.env.MONGO_OPLOG_URL && Tinytest.addAsync(
  'mongo-livedata - oplog - oplogSettings - oplogIncludeCollections',
  async test => {
    const collectionNameA = "oplog-a-" + Random.id();
    const collectionNameB = "oplog-b-" + Random.id();
    const mongoPackageSettings = {
      oplogIncludeCollections: [collectionNameB]
    };
    await oplogOptionsTest({
      test,
      includeCollectionName: collectionNameB,
      excludeCollectionName: collectionNameA,
      mongoPackageSettings,
      functionToRun: oplogSimpleInsertion
    });
  }
);

process.env.MONGO_OPLOG_URL && Tinytest.addAsync(
  'mongo-livedata - oplog - oplogSettings - oplogExcludeCollections & oplogIncludeCollections',
  async test => {
    // should fail, because we don't allow including and excluding at the same time!
    const collectionNameA = "oplog-a-" + Random.id();
    const collectionNameB = "oplog-b-" + Random.id();
    const mongoPackageSettings = {
      oplogIncludeCollections: [collectionNameA],
      oplogExcludeCollections: [collectionNameB]
    };
    try {
      await oplogOptionsTest({
        test,
        includeCollectionName: collectionNameA,
        excludeCollectionName: collectionNameB,
        mongoPackageSettings,
        functionToRun: oplogSimpleInsertion
      });
      test.fail();
    } catch (err) {
      test.expect_fail();
    }
  }
);

process.env.MONGO_OPLOG_URL &&
  Tinytest.addAsync(
    "mongo-livedata - oplog - oplogSettings - oplog doesn't get stuck on waitUntilCaughtUp",
    async (test) => {
      try {
        const includeCollectionName = "oplog-a-" + Random.id();
        const excludeCollectionName = "oplog-b-" + Random.id();
        const mongoPackageSettings = {
          oplogIncludeCollections: [includeCollectionName],
        };

        previousMongoPackageSettings = {
          ...(Meteor.settings?.packages?.mongo || {}),
        };
        if (!Meteor.settings.packages) Meteor.settings.packages = {};
        Meteor.settings.packages.mongo = mongoPackageSettings;

        const myOplogHandle = new MongoInternals.OplogHandle(
          process.env.MONGO_OPLOG_URL,
          "meteor"
        );
        await myOplogHandle._startTrailingPromise;
        MongoInternals.defaultRemoteCollectionDriver().mongo._setOplogHandle(
          myOplogHandle
        );

        const IncludeCollection = new Mongo.Collection(includeCollectionName);
        const ExcludeCollection = new Mongo.Collection(excludeCollectionName);
        await IncludeCollection.rawCollection().insertOne({
          include: "yes",
          foo: "bar",
        });
      
        // Previously, when the last document inserted in the oplog was excluded from the oplog tailing,
        // waitUntilCaughtUp would hang until an oplog-tracked document was inserted.
        // This was preventing the observeChange callbacks from being called.
        await ExcludeCollection.rawCollection().insertOne({
          include: "no",
          foo: "bar",
        });
        const shouldBeTracked = Promise.race([
          new Promise((resolve) => {
            IncludeCollection.find({ include: "yes" }).observeChanges({
              added() {
                resolve(true);
              },
            });
          }),
          new Promise((resolve) => setTimeout(() => resolve(false), 2000)),
        ]);

        test.equal(await shouldBeTracked, true);
      } finally {
        // Reset:
        Meteor.settings.packages.mongo = { ...previousMongoPackageSettings };
        MongoInternals.defaultRemoteCollectionDriver().mongo._setOplogHandle(
          defaultOplogHandle
        );
      }
    }
  );

process.env.MONGO_OPLOG_URL && Tinytest.addAsync(
  'mongo-livedata - oplog - oplogSettings - massiveInsertion - oplogIncludeCollections',
  async test => {
    const collectionNameA = "oplog-a-massive-" + Random.id();
    const collectionNameB = "oplog-b-massive-" + Random.id();
    const mongoPackageSettings = {
      oplogIncludeCollections: [collectionNameA]
    };
    await oplogTailingOptionsTest({
      test,
      includeCollectionName: collectionNameA,
      excludeCollectionName: collectionNameB,
      mongoPackageSettings,
      functionToRun: oplogMassiveInsertion
    });
  }
);

process.env.MONGO_OPLOG_URL && Tinytest.addAsync(
  'mongo-livedata - oplog - oplogSettings - massiveInsertion - oplogExcludeCollections',
  async test => {
    const collectionNameA = "oplog-a-massive-" + Random.id();
    const collectionNameB = "oplog-b-massive-" + Random.id();
    const mongoPackageSettings = {
      oplogExcludeCollections: [collectionNameA]
    };
    await oplogTailingOptionsTest({
      test,
      includeCollectionName: collectionNameB,
      excludeCollectionName: collectionNameA,
      mongoPackageSettings,
      functionToRun: oplogMassiveInsertion
    });
  }
);

process.env.MONGO_OPLOG_URL && Tinytest.addAsync(
  'mongo-livedata - oplog - oplogSettings - transaction - oplogExcludeCollections',
  async test => {
    const collectionNameA = "oplog-a-transaction-" + Random.id();
    const collectionNameB = "oplog-b-transaction-" + Random.id();
    const mongoPackageSettings = {
      oplogExcludeCollections: [collectionNameA]
    };
    await oplogTailingOptionsTest({
      test,
      includeCollectionName: collectionNameB,
      excludeCollectionName: collectionNameA,
      mongoPackageSettings,
      functionToRun: oplogInsertionTransaction
    });
  }
);

process.env.MONGO_OPLOG_URL && Tinytest.addAsync(
  'mongo-livedata - oplog - oplogSettings - transaction - oplogIncludeCollections',
  async test => {
    const collectionNameA = "oplog-a-transaction-" + Random.id();
    const collectionNameB = "oplog-b-transaction-" + Random.id();
    const mongoPackageSettings = {
      oplogIncludeCollections: [collectionNameA]
    };
    await oplogTailingOptionsTest({
      test,
      includeCollectionName: collectionNameA,
      excludeCollectionName: collectionNameB,
      mongoPackageSettings,
      functionToRun: oplogInsertionTransaction
    });
  }
);
  
const sleep = ms => new Promise(resolve => Meteor.setTimeout(resolve, ms));

// Resolves to the promise's outcome, or to 'timed-out' if it is still pending after `ms`.
const within = (promise, ms) => Promise.race([
  promise,
  sleep(ms).then(() => 'timed-out'),
]);

const waitFor = async (condition, timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await sleep(50);
  }
  return false;
};

Tinytest.addAsync(
  'mongo-livedata - oplog - queued fence commits do not deadlock the multiplexer (#14795)',
  async function (test) {
    const collection = new Mongo.Collection(`oplog_besteady_${Random.id()}`);
    const handle = await collection.find({}).observeChangesAsync({ added() {} });
    const driver = handle._multiplexer._observeDriver;
    test.isTrue(driver._usesOplog);

    const originalMultiplexer = driver._multiplexer;
    const queue = new Meteor._AsynchronousQueue();
    const isolatedMultiplexer = {
      onFlush: async callback => {
        await queue.runTask(async () => {
          await callback();
        });
      },
    };
    let reentrantFlushCompleted = false;

    driver._multiplexer = isolatedMultiplexer;

    try {
      driver._writesToCommitWhenWeReachSteady.push({
        committed: async () => {
          await isolatedMultiplexer.onFlush(() => {
            reentrantFlushCompleted = true;
          });
        },
      });

      test.equal(
        await within(driver._beSteady().then(() => 'resolved'), 500),
        'resolved',
        'committing a fence write must not hold the multiplexer queue'
      );
      test.isTrue(
        await waitFor(() => reentrantFlushCompleted, 1000),
        'the fence callback must be able to re-enter the multiplexer queue'
      );
    } finally {
      driver._multiplexer = originalMultiplexer;
      await handle.stop();
    }
  }
);

Tinytest.addAsync(
  'mongo-livedata - oplog - a fence parked on a fetching observer fires after a late write (#14795)',
  async function (test) {
    const fetcher = MongoInternals.defaultRemoteCollectionDriver().mongo._docFetcher;
    const originalFetch = fetcher.fetch;
    const collection = new Mongo.Collection(`oplog_besteady_fence_${Random.id()}`);
    await collection.insertAsync({ _id: 'a', x: 0 });
    await collection.insertAsync({ _id: 'b', x: 0 });

    const events = [];
    const handle = await collection.find({ x: 1 }).observeChangesAsync({
      added(id) {
        events.push(`added ${id}`);
      },
    });
    test.isTrue(handle._multiplexer._observeDriver._usesOplog);

    // Keeps the observer FETCHING when the fence is armed, so the fence parks
    // its write on the observer until the observer is steady.
    fetcher.fetch = async (...args) => {
      await sleep(300);
      return originalFetch.apply(fetcher, args);
    };

    let lateWrite;
    let fired;

    try {
      const fence = new DDPServer._WriteFence();
      fired = new Promise(resolve => fence.onAllCommitted(() => {
        events.push('fence fired');
        resolve('fired');
      }));

      await DDPServer._CurrentWriteFence.withValue(fence, async () => {
        await collection.updateAsync('a', { $set: { x: 1 } });
        // Not awaited, like an app helper called without await: this write
        // joins the fence after it is armed and registers a second
        // before-fire callback on it.
        lateWrite = sleep(50).then(() => collection.updateAsync('b', { $set: { x: 1 } }));
      });
      await fence.arm();

      test.equal(
        await within(fired, 5000),
        'fired',
        'the fence must fire once the observer is steady'
      );
      test.equal(await within(lateWrite, 1000), 1);
      test.equal(
        events,
        ['added a', 'added b', 'fence fired'],
        'the observer must see both writes before the fence fires'
      );
    } finally {
      fetcher.fetch = originalFetch;
      await within(handle.stop(), 1000);
    }
  }
);

// TODO this is commented for now, but we need to find out the cause
// PR: https://github.com/meteor/meteor/pull/12057
// Meteor.isServer && Tinytest.addAsync(
//   "mongo-livedata - oplog - _onFailover",
//   async function (test) {
//     const driver = MongoInternals.defaultRemoteCollectionDriver();
//     const failoverPromise = new Promise(resolve => {
//       driver.mongo._onFailover(() => {
//         resolve(true);
//       });
//     });
//
//
//     await driver.mongo.db.admin().command({
//       replSetStepDown: 1,
//       force: true
//     });
//
//     try {
//       const result = await failoverPromise;
//       test.isTrue(result);
//     } catch (e) {
//       test.fail({ message: "Error waiting on Promise", value: JSON.stringify(e) });
//     }
//   });

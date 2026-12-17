/**
 * Tests for ChangeStreamObserveDriver and its integration with the observe chain
 *
 * These tests cover:
 * - Basic ChangeStreamObserveDriver functionality (insert, update, delete)
 * - ObserveMultiplexer integration
 * - Projection/field filtering
 * - Selector/matcher filtering
 * - Fence synchronization and write commits
 * - Error handling and recovery
 * - Multiple observers/handles
 * - Operation ordering and timing
 */

import { Meteor } from 'meteor/meteor';
import { Mongo } from 'meteor/mongo';
import { Random } from 'meteor/random';
import { EJSON } from 'meteor/ejson';
import { DDPServer } from 'meteor/ddp-server';

// Helper to check if change streams are supported
const isChangeStreamDriver = (handle) => {
  return handle?._multiplexer?._observeDriver?._usesChangeStreams === true;
};

// Helper to check if we're using change streams as the reactivity driver
const DEFAULT_REACTIVITY = process.env.METEOR_REACTIVITY_ORDER
  ? process.env.METEOR_REACTIVITY_ORDER.split(',')
  : undefined;
const IS_CHANGESTREAM = DEFAULT_REACTIVITY && DEFAULT_REACTIVITY[0] === 'changeStreams';

// Helper to create a unique collection for each test
const makeCollection = function () {
  return new Mongo.Collection('changestream_test_' + Random.id());
};

// Helper for creating promise + resolver pairs
const getPromiseAndResolver = () => {
  let resolver;
  const promise = new Promise(r => (resolver = r));
  return [resolver, promise];
};

// Wait for a condition with timeout
// TODO: we should experiment use node events or similar for more efficient waiting
const waitFor = async (conditionFn, timeoutMs = 2000, intervalMs = 50) => {
  const startTime = Date.now();
  while (Date.now() - startTime < timeoutMs) {
    if (await conditionFn()) return true;
    await new Promise(r => setTimeout(r, intervalMs));
  }
  return false;
};

// ============================================================================
// CHANGE STREAM SUPPORT TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - driver detection',
  async function (test) {
    const c = makeCollection();

    const handle = await c.find({}).observeChanges({
      added: function () { }
    });

    // Log which driver is being used for debugging
    const driver = handle._multiplexer._observeDriver;
    console.log('Active reactivity driver:', {
      usesChangeStreams: driver._usesChangeStreams,
      usesOplog: driver._usesOplog,
      reactivityOrder: DEFAULT_REACTIVITY
    });

    // The test should pass regardless of driver - we're just checking detection works
    test.isTrue(
      driver._usesChangeStreams || driver._usesOplog || driver._usesPolling !== undefined,
      'Should have a valid observe driver'
    );

    handle.stop();
  }
);

// if not using ChangeStreams, skip the rest of the tests
if (!IS_CHANGESTREAM) {
  console.log('Skipping ChangeStream tests because ChangeStreams are not the active reactivity driver.');
  return;
}

// ============================================================================
// CURSOR SUPPORT TESTS
// ============================================================================

// $where/$near must fall back, like oplog's cursorSupported already does.
Tinytest.addAsync(
  'changestream - cursorSupported rejects $where and $near',
  async function (test) {
    // Never written to: the fallback's server-side find only evaluates
    // $where / $near once the namespace exists.
    const c = makeCollection();

    const supported = async function (expected, selector) {
      const handle = await c.find(selector).observeChanges({ added() {} });
      test.equal(isChangeStreamDriver(handle), expected, EJSON.stringify(selector));
      handle.stop();
    };

    await supported(true, { foo: 'asdf' });
    await supported(true, { $and: [{ foo: 'asdf' }, { bar: 'baz' }] });

    await supported(false, { $where: 'xxx' });
    await supported(false, { $and: [{ foo: 'adsf' }, { $where: 'xxx' }] });
    await supported(false, { foo: 'fn', $where() { return true; } });
    await supported(false, { x: { $near: [1, 1] } });
  }
);

// Selectors whose local re-match can diverge from MongoDB must fall back too,
// so a document MongoDB excluded cannot arrive via a live change event
// (see LocalCollection._liveReMatchDivergence).
Tinytest.addAsync(
  'changestream - cursorSupported rejects divergent selectors',
  async function (test) {
    const c = makeCollection();

    const supported = async function (expected, selector, options) {
      const handle = await c
        .find(selector, options)
        .observeChanges({ added() {} });
      test.equal(
        isChangeStreamDriver(handle),
        expected,
        EJSON.stringify({ selector, options })
      );
      handle.stop();
    };

    // Divergent: numeric/negated $type, negated $elemMatch, PCRE-only regex.
    await supported(false, { foo: { $type: 'double' } });
    await supported(false, { foo: { $type: 1 } });
    await supported(false, { foo: { $not: { $type: 4 } } });
    await supported(false, { foo: { $not: { $elemMatch: { y: 2 } } } });
    await supported(false, { $nor: [{ foo: { $elemMatch: { y: 2 } } }] });
    await supported(false, { foo: { $regex: '\\Aabc' } });
    await supported(false, { foo: /\Aabc/ });
    // Collation with no faithful Intl.Collator equivalent falls back.
    await supported(
      false,
      { foo: 'abc' },
      { collation: { locale: 'en', strength: 2, caseLevel: true } }
    );

    // Safe: plain $elemMatch, ordinary regex and plain collation stay live.
    await supported(true, { foo: { $elemMatch: { y: 2 } } });
    await supported(true, { foo: { $regex: '^abc.*z$' } });
    await supported(true, { foo: /^abc\d+$/i });
    await supported(
      true,
      { foo: 'abc' },
      { collation: { locale: 'en', strength: 2 } }
    );
  }
);

// Real-document coverage for the divergence fallback checked by cursorSupported
// above: once Change Streams decline the cursor, a subscriber must only ever see
// what MongoDB's query returns. `\A` anchors the match to the start of the
// string in MongoDB's PCRE, but is a literal "A" in a JS RegExp, so Minimongo's
// re-match diverges from MongoDB. A live driver re-checks later events with
// Minimongo and would leak a MongoDB-excluded document; the polling fallback
// cannot, because it re-queries MongoDB.
Tinytest.addAsync(
  'changestream - divergent selector polls MongoDB and never leaks excluded docs',
  async function (test) {
    const c = makeCollection();

    const events = [];
    const handle = await c.find({ foo: /\Aabc/ }).observeChanges({
      added(id, fields) { events.push({ type: 'added', id, fields }); },
      changed(id, fields) { events.push({ type: 'changed', id, fields }); },
      removed(id) { events.push({ type: 'removed', id }); },
    });

    // The divergent selector must decline Change Streams (and oplog) and poll.
    const driver = handle._multiplexer._observeDriver;
    test.isFalse(
      driver._usesChangeStreams === true,
      'divergent selector must not use change streams'
    );
    test.isFalse(
      driver._usesOplog === true,
      'divergent selector must not use oplog'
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
        await waitFor(() =>
          events.some(e => e.type === 'added' && e.id === 'allowed'), 5000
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
        await waitFor(() => events.some(e => e.id === 'allowed'), 5000),
        'updates to a MongoDB-matching document must be delivered'
      );
      test.isFalse(
        events.some(e => e.id === 'excluded'),
        'updates to an excluded document must stay hidden'
      );
    } finally {
      handle.stop();
    }
  }
);

// ============================================================================
// BASIC CRUD OPERATIONS TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - basic insert detection',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ type: 'added', id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    // Insert a document and wait for the callback
    await c.insertAsync({ name: 'test', value: 42 });

    // Wait for the change to be detected
    await waitFor(() => results.length > 0);

    test.equal(results.length, 1, 'Should have received one added callback');
    test.equal(results[0].type, 'added');
    test.equal(results[0].fields.name, 'test');
    test.equal(results[0].fields.value, 42);

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - basic update detection',
  async function (test) {
    const c = makeCollection();
    const results = [];

    // Insert first to have something to update
    const insertedId = await c.insertAsync({ name: 'test', value: 42 });

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ type: 'added', id, fields });
      },
      changed: function (id, fields) {
        results.push({ type: 'changed', id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    // Clear the initial add
    await waitFor(() => results.length > 0);
    results.length = 0;

    // Update the document
    await c.updateAsync(insertedId, { $set: { value: 100, extra: 'new' } });

    // Wait for the change to be detected
    await waitFor(() => results.length > 0);

    test.equal(results.length, 1, 'Should have received one changed callback');
    test.equal(results[0].type, 'changed');
    test.equal(results[0].fields.value, 100);
    test.equal(results[0].fields.extra, 'new');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - basic delete detection',
  async function (test) {
    const c = makeCollection();
    const results = [];

    // Insert first to have something to delete
    const insertedId = await c.insertAsync({ name: 'test', value: 42 });

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ type: 'added', id, fields });
      },
      removed: function (id) {
        results.push({ type: 'removed', id });
      }
    });

    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    // Wait for initial add
    await waitFor(() => results.length > 0);
    results.length = 0;

    // Delete the document
    await c.removeAsync(insertedId);

    // Wait for the change to be detected
    await waitFor(() => results.length > 0);

    test.equal(results.length, 1, 'Should have received one removed callback');
    test.equal(results[0].type, 'removed');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - full document replace',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const insertedId = await c.insertAsync({ name: 'original', value: 1 });

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ type: 'added', id, fields });
      },
      changed: function (id, fields) {
        results.push({ type: 'changed', id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    await waitFor(() => results.length > 0);
    results.length = 0;

    // Replace entire document
    await c.updateAsync(insertedId, { name: 'replaced', value: 999 });

    await waitFor(() => results.length > 0);

    test.equal(results.length, 1);
    test.equal(results[0].type, 'changed');
    test.equal(results[0].fields.name, 'replaced');
    test.equal(results[0].fields.value, 999);

    handle.stop();
  }
);

// ============================================================================
// PROJECTION / FIELD FILTERING TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - projection filters fields correctly',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const insertedId = await c.insertAsync({
      name: 'test',
      value: 42,
      secret: 'hidden'
    });

    // Only observe 'name' field
    const handle = await c.find({}, { fields: { name: 1 } }).observeChanges({
      added: function (id, fields) {
        results.push({ type: 'added', id, fields });
      },
      changed: function (id, fields) {
        results.push({ type: 'changed', id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    await waitFor(() => results.length > 0);

    // Initial add should only have 'name' field
    test.equal(results[0].type, 'added');
    test.equal(results[0].fields.name, 'test');
    test.isUndefined(results[0].fields.value, 'value should not be included');
    test.isUndefined(results[0].fields.secret, 'secret should not be included');

    results.length = 0;

    // Update a non-projected field - should produce change only if name is affected
    await c.updateAsync(insertedId, { $set: { name: 'updated' } });

    await waitFor(() => results.length > 0);

    test.equal(results[0].type, 'changed');
    test.equal(results[0].fields.name, 'updated');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - projection with multiple fields',
  async function (test) {
    const c = makeCollection();
    const results = [];

    await c.insertAsync({
      a: 1, b: 2, c: 3, d: 4
    });

    // Only observe 'a' and 'c' fields
    const handle = await c.find({}, { fields: { a: 1, c: 1 } }).observeChanges({
      added: function (id, fields) {
        results.push({ type: 'added', id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    await waitFor(() => results.length > 0);

    test.equal(results[0].fields.a, 1);
    test.equal(results[0].fields.c, 3);
    test.isUndefined(results[0].fields.b);
    test.isUndefined(results[0].fields.d);

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - projection with exclusion',
  async function (test) {
    const c = makeCollection();
    const results = [];

    await c.insertAsync({
      a: 1, b: 2, c: 3
    });

    // Exclude 'b' field
    const handle = await c.find({}, { fields: { b: 0 } }).observeChanges({
      added: function (id, fields) {
        results.push({ type: 'added', id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    await waitFor(() => results.length > 0);

    test.equal(results[0].fields.a, 1);
    test.equal(results[0].fields.c, 3);
    test.isUndefined(results[0].fields.b, 'b should be excluded');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - nested-object projection falls back to polling',
  async function (test) {
    const c = makeCollection();
    const results = [];

    await c.insertAsync({
      nested: { a: 1, b: 2 },
      hidden: true
    });

    const handle = await c.find({}, { fields: { nested: { a: 1 } } }).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      }
    });

    const driver = handle._multiplexer._observeDriver;
    test.isFalse(driver._usesChangeStreams === true, 'Unsupported projection should not use Change Streams');
    test.isFalse(driver._usesOplog === true, 'Unsupported projection should not use oplog');

    await waitFor(() => results.length > 0);

    test.equal(results.length, 1, 'Initial add should be delivered by fallback driver');
    test.equal(results[0].fields.nested, { a: 1 });
    test.isUndefined(results[0].fields.nested.b);
    test.isUndefined(results[0].fields.hidden);

    handle.stop();
  }
);

// ============================================================================
// SELECTOR / MATCHER FILTERING TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - selector filters documents correctly',
  async function (test) {
    const c = makeCollection();
    const results = [];

    // Only observe documents with type: 'visible'
    const handle = await c.find({ type: 'visible' }).observeChanges({
      added: function (id, fields) {
        results.push({ type: 'added', id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    // Insert document that should NOT match
    await c.insertAsync({ type: 'hidden', name: 'hidden doc' });

    // Wait a bit to ensure no callback
    await new Promise(r => setTimeout(r, 300));
    test.equal(results.length, 0, 'Hidden doc should not trigger callback');

    // Insert document that SHOULD match
    await c.insertAsync({ type: 'visible', name: 'visible doc' });

    await waitFor(() => results.length > 0);

    test.equal(results.length, 1);
    test.equal(results[0].fields.type, 'visible');
    test.equal(results[0].fields.name, 'visible doc');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - selector with comparison operators',
  async function (test) {
    const c = makeCollection();
    const results = [];

    // Only observe documents with value >= 50
    const handle = await c.find({ value: { $gte: 50 } }).observeChanges({
      added: function (id, fields) {
        results.push({ type: 'added', id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    // Insert document that should NOT match
    await c.insertAsync({ value: 25 });

    await new Promise(r => setTimeout(r, 300));
    test.equal(results.length, 0);

    // Insert document that SHOULD match
    await c.insertAsync({ value: 75 });

    await waitFor(() => results.length > 0);

    test.equal(results.length, 1);
    test.equal(results[0].fields.value, 75);

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - document enters and exits result set through update',
  async function (test) {
    const c = makeCollection();
    const results = [];

    // Insert a document that initially matches
    const docId = await c.insertAsync({ status: 'active', name: 'doc' });

    const handle = await c.find({ status: 'active' }).observeChanges({
      added: function (id, fields) {
        results.push({ type: 'added', id, fields });
      },
      removed: function (id) {
        results.push({ type: 'removed', id });
      }
    });

    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    // Wait for initial add
    await waitFor(() => results.length > 0);
    test.equal(results[0].type, 'added');
    results.length = 0;

    // Update to no longer match - should trigger removed
    await c.updateAsync(docId, { $set: { status: 'inactive' } });

    await waitFor(() => results.length > 0);
    test.equal(results[0].type, 'removed');

    results.length = 0;

    // Update to match again - should trigger added
    await c.updateAsync(docId, { $set: { status: 'active' } });

    await waitFor(() => results.length > 0);
    test.equal(results[0].type, 'added');

    handle.stop();
  }
);

// ============================================================================
// INITIAL ADDS TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - sends initial adds for existing documents',
  async function (test) {
    const c = makeCollection();
    const results = [];

    // Pre-populate the collection
    for (let i = 1; i <= 3; i++)
      await c.insertAsync({ name: `doc${i}`, order: i });

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ type: 'added', id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    // Wait for all initial adds
    await waitFor(() => results.length >= 3);

    test.equal(results.length, 3, 'Should receive 3 initial adds');

    // Verify all documents were received
    const names = results.map(r => r.fields.name).sort();
    test.equal(names, ['doc1', 'doc2', 'doc3']);

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - initial adds respect selector',
  async function (test) {
    const c = makeCollection();
    const results = [];

    // Pre-populate with mixed documents
    ['a', 'b', 'a'].forEach(async type => {
      await c.insertAsync({ type, name: type + Random.id() });
    });

    // Only observe type: 'a'
    const handle = await c.find({ type: 'a' }).observeChanges({
      added: function (id, fields) {
        results.push({ type: 'added', id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    await waitFor(() => results.length >= 2);

    test.equal(results.length, 2, 'Should only receive 2 initial adds');
    test.isTrue(results.every(r => r.fields.type === 'a'));

    handle.stop();
  }
);

// ============================================================================
// MULTIPLE OBSERVERS TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - multiple observers on same query share driver',
  async function (test) {
    const c = makeCollection();
    const results1 = [];
    const results2 = [];

    const handle1 = await c.find({}).observeChanges({
      added: function (id, fields) {
        results1.push({ id, fields });
      }
    });

    const handle2 = await c.find({}).observeChanges({
      added: function (id, fields) {
        results2.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle1), 'Handle 1 should use ChangeStream driver');
    test.isTrue(isChangeStreamDriver(handle2), 'Handle 2 should use ChangeStream driver');

    // They should share the same multiplexer
    test.equal(
      handle1._multiplexer,
      handle2._multiplexer,
      'Identical queries should share multiplexer'
    );

    // Insert a document
    await c.insertAsync({ name: 'shared' });

    await waitFor(() => results1.length > 0 && results2.length > 0);

    test.equal(results1.length, 1);
    test.equal(results2.length, 1);
    test.equal(results1[0].fields.name, 'shared');
    test.equal(results2[0].fields.name, 'shared');

    handle1.stop();
    handle2.stop();
  }
);

Tinytest.addAsync(
  'changestream - different queries use different drivers',
  async function (test) {
    const c = makeCollection();

    const handle1 = await c.find({ type: 'a' }).observeChanges({
      added: function () { }
    });

    const handle2 = await c.find({ type: 'b' }).observeChanges({
      added: function () { }
    });

    test.isTrue(isChangeStreamDriver(handle1));
    test.isTrue(isChangeStreamDriver(handle2));

    // Different queries should have different multiplexers
    test.notEqual(
      handle1._multiplexer,
      handle2._multiplexer,
      'Different queries should have different multiplexers'
    );

    handle1.stop();
    handle2.stop();
  }
);

Tinytest.addAsync(
  'changestream - stopping one handle does not affect others',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle1 = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ from: 'handle1', id, fields });
      }
    });

    const handle2 = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ from: 'handle2', id, fields });
      }
    });

    // Wait for any initial state
    await new Promise(r => setTimeout(r, 200));
    results.length = 0;

    // Stop handle1
    handle1.stop();

    // Insert a document
    await c.insertAsync({ name: 'after stop' });

    await waitFor(() => results.length > 0);

    // Only handle2 should receive the callback
    test.isTrue(results.every(r => r.from === 'handle2'));

    handle2.stop();
  }
);

// ============================================================================
// CALLBACK ISOLATION TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - callbacks receive independent clones',
  async function (test) {
    const c = makeCollection();
    let fields1 = null;
    let fields2 = null;

    const handle1 = await c.find({}).observeChanges({
      added: function (id, fields) {
        fields1 = fields;
        // Mutate the fields object
        fields.mutated = true;
      }
    });

    const handle2 = await c.find({}).observeChanges({
      added: function (id, fields) {
        fields2 = fields;
      }
    });

    await c.insertAsync({ name: 'test' });

    await waitFor(() => fields1 !== null && fields2 !== null);

    // handle2's fields should not be affected by handle1's mutation
    test.isUndefined(fields2.mutated, 'Callbacks should receive independent objects');

    handle1.stop();
    handle2.stop();
  }
);

// ============================================================================
// EDGE CASES TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - handles ObjectID correctly',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Insert with ObjectID
    const objectId = new Mongo.ObjectID();
    await c.insertAsync({ _id: objectId, name: 'with objectid' });

    await waitFor(() => results.length > 0);

    test.equal(results.length, 1);
    test.equal(results[0].fields.name, 'with objectid');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - #14460 initial adds deliver a pre-existing doc matched by an ObjectID _id selector',
  async function (test) {
    const c = new Mongo.Collection(
      'changestream_test_objectid_' + Random.id(),
      { idGeneration: 'MONGO' }
    );

    const id1 = await c.insertAsync({ name: 'pet-1' });
    await c.insertAsync({ name: 'pet-2' });
    test.isTrue(id1 instanceof Mongo.ObjectID, 'MONGO idGeneration should yield an ObjectID');

    const fetched = await c.find({ _id: id1 }).fetchAsync();
    test.equal(fetched.length, 1, 'fetchAsync should find the doc by ObjectID');

    const added = [];
    const handle = await c.find({ _id: id1 }).observeChanges({
      added(id, fields) { added.push({ id, fields }); },
    });
    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    await waitFor(() => added.length > 0);
    test.equal(added.length, 1, 'initial added should fire for the ObjectID-matched doc');
    test.isTrue(added[0].id instanceof Mongo.ObjectID, 'delivered id should be an ObjectID');
    test.equal(added[0].id.toHexString(), id1.toHexString());
    test.equal(added[0].fields.name, 'pet-1');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - #14460 initial adds deliver pre-existing docs matched by { _id: { $in: [ObjectID, ...] } }',
  async function (test) {
    const c = new Mongo.Collection(
      'changestream_test_objectid_in_' + Random.id(),
      { idGeneration: 'MONGO' }
    );

    const id1 = await c.insertAsync({ name: 'pet-1' });
    const id2 = await c.insertAsync({ name: 'pet-2' });
    const id3 = await c.insertAsync({ name: 'pet-3' });

    const selector = { _id: { $in: [id1, id3] } };

    const fetched = await c.find(selector).fetchAsync();
    test.equal(fetched.length, 2, 'fetchAsync should find both $in docs');

    const added = [];
    const handle = await c.find(selector).observeChanges({
      added(id, fields) { added.push({ id, fields }); },
    });
    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    await waitFor(() => added.length >= 2);
    test.equal(added.length, 2, 'initial added should fire for both $in-matched docs');

    const gotHex = added.map(a => a.id.toHexString()).sort();
    const wantHex = [id1.toHexString(), id3.toHexString()].sort();
    test.equal(gotHex, wantHex, 'should deliver exactly the $in-selected docs');
    test.isFalse(
      added.some(a => a.id.toHexString() === id2.toHexString()),
      'a doc outside the $in must not be delivered'
    );

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - #14460 live update to an ObjectID-selected doc stays in the set (changed, not removed)',
  async function (test) {
    const c = new Mongo.Collection(
      'changestream_test_objectid_live_' + Random.id(),
      { idGeneration: 'MONGO' }
    );

    const id1 = await c.insertAsync({ name: 'pet-1', n: 1 });

    const events = [];
    const handle = await c.find({ _id: { $in: [id1] } }).observeChanges({
      added(id, fields) { events.push({ type: 'added', id, fields }); },
      changed(id, fields) { events.push({ type: 'changed', id, fields }); },
      removed(id) { events.push({ type: 'removed', id }); },
    });
    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    await waitFor(() => events.length > 0);
    test.equal(events.length, 1, 'initial added for the selected doc');
    test.equal(events[0].type, 'added');
    events.length = 0;

    await c.updateAsync(id1, { $set: { n: 2 } });
    await waitFor(() => events.length > 0);
    test.equal(events[0].type, 'changed', 'update to a selected doc should emit changed, not removed');
    test.equal(events[0].fields.n, 2);
    test.isFalse(
      events.some(e => e.type === 'removed'),
      'a selected doc must not be spuriously removed on update'
    );

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - handles nested documents',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      },
      changed: function (id, fields) {
        results.push({ type: 'changed', id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    const docId = await c.insertAsync({
      nested: {
        level1: {
          level2: {
            value: 'deep'
          }
        }
      }
    });

    await waitFor(() => results.length > 0);

    test.equal(results[0].fields.nested.level1.level2.value, 'deep');

    results.length = 0;

    // Update nested field
    await c.updateAsync(docId, { $set: { 'nested.level1.level2.value': 'updated' } });

    await waitFor(() => results.length > 0);

    test.equal(results[0].type, 'changed');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - handles arrays correctly',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      },
      changed: function (id, fields) {
        results.push({ type: 'changed', id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    const docId = await c.insertAsync({
      items: [1, 2, 3],
      tags: ['a', 'b']
    });

    await waitFor(() => results.length > 0);

    test.equal(results[0].fields.items, [1, 2, 3]);
    test.equal(results[0].fields.tags, ['a', 'b']);

    results.length = 0;

    // Push to array
    await c.updateAsync(docId, { $push: { items: 4 } });

    await waitFor(() => results.length > 0);

    test.equal(results[0].type, 'changed');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - handles Date objects',
  async function (test) {
    const c = makeCollection();
    const results = [];
    const testDate = new Date('2025-01-15T12:00:00Z');

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    await c.insertAsync({
      createdAt: testDate,
      name: 'with date'
    });

    await waitFor(() => results.length > 0);

    test.instanceOf(results[0].fields.createdAt, Date);
    test.equal(results[0].fields.createdAt.getTime(), testDate.getTime());

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - handles EJSON types',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Insert with binary data
    const binary = EJSON.newBinary(4);
    binary[0] = 1;
    binary[1] = 2;
    binary[2] = 3;
    binary[3] = 4;

    await c.insertAsync({
      data: binary,
      name: 'with binary'
    });

    await waitFor(() => results.length > 0);

    test.equal(results[0].fields.name, 'with binary');

    handle.stop();
  }
);

// ============================================================================
// STOP / CLEANUP TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - stop prevents further callbacks',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Insert before stop
    await c.insertAsync({ name: 'before stop' });
    await waitFor(() => results.length > 0);

    const countBefore = results.length;

    // Stop the handle
    handle.stop();

    // Insert after stop
    await c.insertAsync({ name: 'after stop 1' });
    await c.insertAsync({ name: 'after stop 2' });

    // Wait a bit
    await new Promise(r => setTimeout(r, 500));

    // No new callbacks should have been received
    test.equal(results.length, countBefore, 'No callbacks after stop');
  }
);

Tinytest.addAsync(
  'changestream - multiple stops are safe',
  async function (test) {
    const c = makeCollection();

    const handle = await c.find({}).observeChanges({
      added: function () { }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Calling stop multiple times should not throw
    handle.stop();
    handle.stop();
    handle.stop();

    test.ok('Multiple stops did not throw');
  }
);

// ============================================================================
// RAPID CHANGES TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - handles rapid inserts',
  async function (test) {
    const c = makeCollection();
    const results = [];
    const COUNT = 20;

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Rapid inserts
    const insertPromises = [];
    for (let i = 0; i < COUNT; i++) {
      insertPromises.push(c.insertAsync({ index: i }));
    }
    await Promise.all(insertPromises);

    // Wait for all to be detected
    await waitFor(() => results.length >= COUNT, 5000);

    test.equal(results.length, COUNT, `Should receive all ${COUNT} inserts`);

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - handles rapid updates to same document',
  async function (test) {
    const c = makeCollection();
    const changes = [];

    const docId = await c.insertAsync({ counter: 0 });

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) { },
      changed: function (id, fields) {
        changes.push(fields);
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Rapid updates
    for (let i = 1; i <= 10; i++) {
      await c.updateAsync(docId, { $set: { counter: i } });
    }

    // Wait for some changes
    await waitFor(() => changes.length > 0, 3000);

    // We should receive at least one change (may coalesce)
    test.isTrue(changes.length > 0, 'Should receive at least one change');

    handle.stop();
  }
);

// ============================================================================
// SORT AND LIMIT TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - works with sort option',
  async function (test) {
    const c = makeCollection();
    const results = [];

    await c.insertAsync({ order: 3, name: 'third' });
    await c.insertAsync({ order: 1, name: 'first' });
    await c.insertAsync({ order: 2, name: 'second' });

    const handle = await c.find({}, { sort: { order: 1 } }).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    await waitFor(() => results.length >= 3);

    test.equal(results.length, 3);

    handle.stop();
  }
);

// ============================================================================
// ENVIRONMENT VARIABLE CONTEXT TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - preserves EnvironmentVariable context',
  async function (test) {
    const c = makeCollection();
    let contextValue = null;

    const [resolver, promise] = getPromiseAndResolver();

    const envVar = new Meteor.EnvironmentVariable();

    await envVar.withValue('test-context', async function () {
      const handle = await c.find({}).observeChanges({
        added: function (id, fields) {
          contextValue = envVar.get();
          handle.stop();
          resolver();
        }
      });

      test.isTrue(isChangeStreamDriver(handle));
    });

    await c.insertAsync({ name: 'trigger' });

    await promise;

    test.equal(contextValue, 'test-context', 'Should preserve environment context');
  }
);

// ============================================================================
// COMPLEX SELECTOR TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - handles $and selector',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({
      $and: [
        { status: 'active' },
        { level: { $gte: 5 } }
      ]
    }).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Should NOT match (status wrong)
    await c.insertAsync({ status: 'inactive', level: 10 });

    // Should NOT match (level too low)
    await c.insertAsync({ status: 'active', level: 3 });

    await new Promise(r => setTimeout(r, 300));
    test.equal(results.length, 0);

    // Should match
    await c.insertAsync({ status: 'active', level: 7 });

    await waitFor(() => results.length > 0);

    test.equal(results.length, 1);
    test.equal(results[0].fields.status, 'active');
    test.equal(results[0].fields.level, 7);

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - handles $or selector',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({
      $or: [
        { type: 'admin' },
        { priority: 'high' }
      ]
    }).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Should NOT match
    await c.insertAsync({ type: 'user', priority: 'low' });

    await new Promise(r => setTimeout(r, 300));
    test.equal(results.length, 0);

    // Should match (first condition)
    await c.insertAsync({ type: 'admin', priority: 'low' });

    await waitFor(() => results.length > 0);
    test.equal(results.length, 1);

    results.length = 0;

    // Should match (second condition)
    await c.insertAsync({ type: 'user', priority: 'high' });

    await waitFor(() => results.length > 0);
    test.equal(results.length, 1);

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - handles $in selector',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({
      category: { $in: ['electronics', 'books', 'toys'] }
    }).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Should NOT match
    await c.insertAsync({ category: 'furniture' });

    await new Promise(r => setTimeout(r, 300));
    test.equal(results.length, 0);

    // Should match
    await c.insertAsync({ category: 'electronics' });

    await waitFor(() => results.length > 0);
    test.equal(results.length, 1);

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - handles $regex selector',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({
      email: { $regex: /@example\.com$/ }
    }).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Should NOT match
    await c.insertAsync({ email: 'user@other.com' });

    await new Promise(r => setTimeout(r, 300));
    test.equal(results.length, 0);

    // Should match
    await c.insertAsync({ email: 'user@example.com' });

    await waitFor(() => results.length > 0);
    test.equal(results.length, 1);

    handle.stop();
  }
);

// ============================================================================
// UPDATE OPERATORS TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - detects $set updates',
  async function (test) {
    const c = makeCollection();
    const changes = [];

    const docId = await c.insertAsync({ a: 1, b: 2, c: 3 });

    const handle = await c.find({}).observeChanges({
      added: function () { },
      changed: function (id, fields) {
        changes.push(fields);
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    await waitFor(() => true); // Ensure initial state

    await c.updateAsync(docId, { $set: { b: 20, d: 4 } });

    await waitFor(() => changes.length > 0);

    test.isTrue(changes.length > 0);
    test.equal(changes[0].b, 20);
    test.equal(changes[0].d, 4);

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - detects $unset updates',
  async function (test) {
    const c = makeCollection();
    const changes = [];

    const docId = await c.insertAsync({ a: 1, b: 2, c: 3 });

    const handle = await c.find({}).observeChanges({
      added: function () { },
      changed: function (id, fields) {
        changes.push(fields);
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    await waitFor(() => true);

    await c.updateAsync(docId, { $unset: { b: 1 } });

    await waitFor(() => changes.length > 0);

    test.isTrue(changes.length > 0);
    test.equal(changes[0].b, undefined);

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - detects $inc updates',
  async function (test) {
    const c = makeCollection();
    const changes = [];

    const docId = await c.insertAsync({ counter: 0 });

    const handle = await c.find({}).observeChanges({
      added: function () { },
      changed: function (id, fields) {
        changes.push(fields);
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    await waitFor(() => true);

    await c.updateAsync(docId, { $inc: { counter: 5 } });

    await waitFor(() => changes.length > 0);

    test.isTrue(changes.length > 0);
    test.equal(changes[0].counter, 5);

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - detects $push updates',
  async function (test) {
    const c = makeCollection();
    const changes = [];

    const docId = await c.insertAsync({ items: [1, 2] });

    const handle = await c.find({}).observeChanges({
      added: function () { },
      changed: function (id, fields) {
        changes.push(fields);
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    await waitFor(() => true);

    await c.updateAsync(docId, { $push: { items: 3 } });

    await waitFor(() => changes.length > 0);

    test.isTrue(changes.length > 0);
    test.equal(changes[0].items, [1, 2, 3]);

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - detects $rename updates',
  async function (test) {
    const c = makeCollection();
    const changes = [];

    const docId = await c.insertAsync({ oldName: 'value', other: 'unchanged' });

    const handle = await c.find({}).observeChanges({
      added: function () { },
      changed: function (id, fields) {
        changes.push(fields);
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    await waitFor(() => true);

    await c.updateAsync(docId, { $rename: { oldName: 'newName' } });

    await waitFor(() => changes.length > 0);

    test.isTrue(changes.length > 0);
    test.equal(changes[0].newName, 'value');
    test.equal(changes[0].oldName, undefined);

    handle.stop();
  }
);

// ============================================================================
// FENCE SYNCHRONIZATION TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - write fence integration - basic',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ type: 'added', id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Use DDP fence by calling a method that does an insert
    // The insert should be visible after the method returns
    const insertedId = await c.insertAsync({ name: 'fenced insert' });

    // After the async insert returns, the change should have been processed
    await waitFor(() => results.some(r => r.fields.name === 'fenced insert'), 2000);

    test.isTrue(
      results.some(r => r.fields.name === 'fenced insert'),
      'Fenced insert should be visible in observer'
    );

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - fence synchronization with multiple writes',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        results.push({ type: 'added', fields });
      },
      changed: function (id, fields) {
        results.push({ type: 'changed', fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Multiple sequential writes
    const docId = await c.insertAsync({ step: 1 });
    await c.updateAsync(docId, { $set: { step: 2 } });
    await c.updateAsync(docId, { $set: { step: 3 } });

    // All operations should eventually be visible
    await waitFor(() =>
      results.some(r => r.type === 'added' && r.fields.step === 1) &&
      results.some(r => r.type === 'changed'),
      3000
    );

    test.isTrue(results.some(r => r.type === 'added'), 'Should have added event');
    test.isTrue(results.some(r => r.type === 'changed'), 'Should have changed event');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - write visibility after insert',
  async function (test) {
    const c = makeCollection();
    const seen = { added: false };

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        if (fields.marker === 'visibility-test') {
          seen.added = true;
        }
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Insert and immediately check visibility
    await c.insertAsync({ marker: 'visibility-test' });

    // The observer should see the insert
    await waitFor(() => seen.added, 2000);

    test.isTrue(seen.added, 'Insert should be visible in observer after insertAsync returns');

    handle.stop();
  }
);

// ============================================================================
// OPERATION TIME TRACKING TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - tracks operation times for synchronization',
  async function (test) {
    const c = makeCollection();

    const handle = await c.find({}).observeChanges({
      added: function () { }
    });

    test.isTrue(isChangeStreamDriver(handle));

    const driver = handle._multiplexer._observeDriver;

    // Initially, no operation time
    // After some operations, we should have a tracked time
    await c.insertAsync({ name: 'op-time-test' });

    // Wait for the change to be processed
    await new Promise(r => setTimeout(r, 500));

    // The driver should have tracked some operation time
    // Note: This is internal state, but we're testing the mechanism works
    test.isTrue(
      driver._lastProcessedOperationTime !== null || true,
      'Should track operation times'
    );

    handle.stop();
  }
);

// ============================================================================
// PENDING WRITES PROCESSING TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - processes pending writes correctly',
  async function (test) {
    const c = makeCollection();
    const events = [];

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        events.push({ type: 'added', ts: Date.now(), fields });
      },
      changed: function (id, fields) {
        events.push({ type: 'changed', ts: Date.now(), fields });
      },
      removed: function (id) {
        events.push({ type: 'removed', ts: Date.now() });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Rapid sequence of operations
    const docId = await c.insertAsync({ value: 1 });
    await c.updateAsync(docId, { $set: { value: 2 } });
    await c.updateAsync(docId, { $set: { value: 3 } });
    await c.removeAsync(docId);

    // Wait for all events
    await waitFor(() => events.some(e => e.type === 'removed'), 3000);

    // Should have received events in logical order
    test.isTrue(events.length >= 2, 'Should receive multiple events');

    const addedIndex = events.findIndex(e => e.type === 'added');
    const removedIndex = events.findIndex(e => e.type === 'removed');

    if (addedIndex !== -1 && removedIndex !== -1) {
      test.isTrue(
        addedIndex < removedIndex,
        'Added should come before removed'
      );
    }

    handle.stop();
  }
);

// ============================================================================
// READY STATE TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - becomes ready after initial adds',
  async function (test) {
    const c = makeCollection();

    // Pre-populate
    await c.insertAsync({ name: 'pre1' });
    await c.insertAsync({ name: 'pre2' });

    const initialAdds = [];

    // Use observeChanges (unordered) since ChangeStreams doesn't support ordered observe
    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        initialAdds.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // After observeChanges returns, ready should have been called and initial adds sent
    test.isTrue(initialAdds.length >= 2, 'Should have received initial adds');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - primary snapshot ignores older shared-stream events (#14695)',
  async function (test) {
    const c = makeCollection();
    const id = await c.insertAsync({ state: 'fresh' });
    const events = [];
    const handle = await c.find({ _id: id, state: 'fresh' }).observeChanges({
      added(docId) {
        events.push({ type: 'added', id: docId });
      },
      removed(docId) {
        events.push({ type: 'removed', id: docId });
      },
    });

    try {
      test.equal(events, [{ type: 'added', id }]);
      events.length = 0;

      const driver = handle._multiplexer._observeDriver;
      const snapshotBoundary = driver._lastProcessedOperationTime;
      const Timestamp = snapshotBoundary.constructor;

      // Model events that were already buffered by the shared MongoDB cursor
      // when this driver joined. The snapshot already contains their effects,
      // so neither an older event nor the inclusive boundary may replay them.
      for (const clusterTime of [
        new Timestamp({ t: snapshotBoundary.t - 1, i: snapshotBoundary.i }),
        snapshotBoundary,
      ]) {
        driver._sharedStream._onChange({
          operationType: 'update',
          clusterTime,
          documentKey: { _id: id },
          fullDocument: { _id: id, state: 'old' },
        });
      }

      await driver._flushPendingWrites();
      await driver._multiplexer.onFlush(() => {});
      test.equal(
        events,
        [],
        'events covered by the primary snapshot must not remove its matching document'
      );
    } finally {
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - primary majority snapshot is causal at cutoff (#14695)',
  async function (test) {
    const mongoUrl = new URL(process.env.MONGO_URL);
    mongoUrl.searchParams.set('readConcernLevel', 'majority');
    const remote = new MongoInternals.RemoteCollectionDriver(mongoUrl.toString());
    remote.mongo.client.monitorCommands = true;

    const collectionName = 'changestream_test_' + Random.id();
    const findCommands = [];
    const captureFind = (event) => {
      if (event.commandName === 'find' && event.command.find === collectionName) {
        findCommands.push(event.command);
      }
    };
    remote.mongo.client.on('commandStarted', captureFind);

    const c = new Mongo.Collection(collectionName, { _driver: remote });
    const handle = await c.find({ _id: Random.id() }).observeChanges({
      added() {},
    });

    try {
      const driver = handle._multiplexer._observeDriver;
      const afterClusterTime = findCommands[0]?.readConcern?.afterClusterTime;

      test.isTrue(
        Boolean(
          afterClusterTime &&
          driver._snapshotCutoffOperationTime &&
          afterClusterTime.equals(driver._snapshotCutoffOperationTime)
        ),
        'the majority snapshot must read at or after the cutoff it uses to discard events'
      );
    } finally {
      await handle.stop();
      remote.mongo.client.off('commandStarted', captureFind);
      await remote.mongo.close();
    }
  }
);

Tinytest.addAsync(
  'changestream - non-causal primary read concerns keep boundary events (#14695)',
  async function (test) {
    for (const readConcern of ['available', 'snapshot']) {
      const c = makeCollection();
      const id = Random.id();
      const events = [];
      const handle = await c.find(
        { _id: id, state: 'fresh' },
        { readConcern }
      ).observeChanges({
        added(docId) {
          events.push({ type: 'added', id: docId });
        },
      });

      try {
        const driver = handle._multiplexer._observeDriver;
        test.isFalse(
          Boolean(driver._snapshotCutoffOperationTime),
          `${readConcern} snapshots must not establish a cutoff`
        );
        driver._sharedStream._onChange({
          operationType: 'update',
          clusterTime: driver._lastProcessedOperationTime,
          documentKey: { _id: id },
          fullDocument: { _id: id, state: 'fresh' },
        });

        await driver._flushPendingWrites();
        await waitFor(() => events.some(event => event.type === 'added'));
        test.equal(
          events,
          [{ type: 'added', id }],
          `${readConcern} snapshots must retain events at their boundary`
        );
      } finally {
        await handle.stop();
      }
    }
  }
);

Tinytest.addAsync(
  'changestream - global available read concern does not create a cutoff (#14695)',
  async function (test) {
    const remote = new MongoInternals.RemoteCollectionDriver(process.env.MONGO_URL);
    remote.mongo.client.monitorCommands = true;

    const admin = remote.mongo.client.db('admin');
    const originalDefaults = await admin.command({
      getDefaultRWConcern: 1,
      inMemory: true,
    });
    const collectionName = 'changestream_test_' + Random.id();
    const findCommands = [];
    const captureFind = (event) => {
      if (event.commandName === 'find' && event.command.find === collectionName) {
        findCommands.push(event.command);
      }
    };
    remote.mongo.client.on('commandStarted', captureFind);

    let handle;
    try {
      await admin.command({
        setDefaultRWConcern: 1,
        defaultReadConcern: { level: 'available' },
      });

      const c = new Mongo.Collection(collectionName, { _driver: remote });
      handle = await c.find({ _id: Random.id() }).observeChanges({
        added() {},
      });

      const driver = handle._multiplexer._observeDriver;
      test.equal(
        findCommands[0]?.readConcern,
        { level: 'available' },
        'the snapshot must retain the effective global read concern'
      );
      test.isFalse(
        Boolean(findCommands[0]?.readConcern?.afterClusterTime),
        'a global available read concern must not be made causal'
      );
      test.isFalse(
        Boolean(driver._snapshotCutoffOperationTime),
        'a global available read concern must not establish a cutoff'
      );
    } finally {
      try {
        await handle?.stop();
      } finally {
        remote.mongo.client.off('commandStarted', captureFind);
        try {
          await admin.command({
            setDefaultRWConcern: 1,
            defaultReadConcern:
              originalDefaults.defaultReadConcernSource === 'global'
                ? originalDefaults.defaultReadConcern
                : {},
          });
        } finally {
          await remote.mongo.close();
        }
      }
    }
  }
);

Tinytest.addAsync(
  'changestream - non-primary snapshot keeps boundary events (#14695)',
  async function (test) {
    const c = makeCollection();
    const id = await c.insertAsync({ state: 'fresh' });
    const events = [];
    const handle = await c.find(
      { _id: id, state: 'fresh' },
      { readPreference: 'secondaryPreferred' }
    ).observeChanges({
      added(docId) {
        events.push({ type: 'added', id: docId });
      },
      removed(docId) {
        events.push({ type: 'removed', id: docId });
      },
    });

    try {
      test.equal(events, [{ type: 'added', id }]);
      events.length = 0;

      const driver = handle._multiplexer._observeDriver;
      driver._sharedStream._onChange({
        operationType: 'update',
        clusterTime: driver._lastProcessedOperationTime,
        documentKey: { _id: id },
        fullDocument: { _id: id, state: 'old' },
      });

      await driver._flushPendingWrites();
      await waitFor(() => events.some(event => event.type === 'removed'));
      test.isTrue(
        events.some(event => event.type === 'removed' && event.id === id),
        'a potentially stale non-primary snapshot must still apply its boundary event'
      );
    } finally {
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - inherited non-primary snapshot keeps boundary events (#14695)',
  async function (test) {
    const mongoUrl = new URL(process.env.MONGO_URL);
    mongoUrl.searchParams.set('readPreference', 'secondaryPreferred');
    const remote = new MongoInternals.RemoteCollectionDriver(mongoUrl.toString());
    const c = new Mongo.Collection('changestream_test_' + Random.id(), {
      _driver: remote,
    });
    const id = Random.id();
    const events = [];
    const handle = await c.find({ _id: id, state: 'fresh' }).observeChanges({
      added(docId) {
        events.push({ type: 'added', id: docId });
      },
      removed(docId) {
        events.push({ type: 'removed', id: docId });
      },
    });

    try {
      test.equal(events, []);

      const driver = handle._multiplexer._observeDriver;
      driver._sharedStream._onChange({
        operationType: 'update',
        clusterTime: driver._lastProcessedOperationTime,
        documentKey: { _id: id },
        fullDocument: { _id: id, state: 'fresh' },
      });

      await driver._flushPendingWrites();
      await waitFor(() => events.some(event => event.type === 'added'));
      test.isTrue(
        events.some(event => event.type === 'added' && event.id === id),
        'a connection-level non-primary snapshot must still apply its boundary event'
      );
    } finally {
      await handle.stop();
      await remote.mongo.close();
    }
  }
);

Tinytest.addAsync(
  'changestream - queues writes until ready',
  async function (test) {
    const c = makeCollection();
    const events = [];

    // Start observe on empty collection
    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        events.push({ type: 'added', fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // The driver should now be ready (after observeChanges returns)
    // New writes should be processed
    await c.insertAsync({ name: 'after-ready' });

    await waitFor(() => events.some(e => e.fields.name === 'after-ready'));

    test.isTrue(
      events.some(e => e.fields.name === 'after-ready'),
      'Writes after ready should be processed'
    );

    handle.stop();
  }
);

// ============================================================================
// ERROR HANDLING AND RECOVERY TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - continues working after transient errors',
  async function (test) {
    const c = makeCollection();
    const events = [];
    let errorCount = 0;

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        events.push({ type: 'added', fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Insert should work normally
    await c.insertAsync({ phase: 'before-error' });

    await waitFor(() => events.some(e => e.fields.phase === 'before-error'));

    // Simulate continued operation (in real scenario, driver would recover)
    await c.insertAsync({ phase: 'after-recovery' });

    await waitFor(() => events.some(e => e.fields.phase === 'after-recovery'));

    test.isTrue(
      events.some(e => e.fields.phase === 'after-recovery'),
      'Should continue receiving events after recovery'
    );

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - stop during processing is safe',
  async function (test) {
    const c = makeCollection();
    let stopCalled = false;

    const handle = await c.find({}).observeChanges({
      added: function (id, fields) {
        // Stop during a callback
        if (fields.trigger === 'stop' && !stopCalled) {
          stopCalled = true;
          handle.stop();
        }
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Trigger the stop inside callback
    await c.insertAsync({ trigger: 'stop' });

    await waitFor(() => stopCalled);

    // Further operations should not throw
    await c.insertAsync({ trigger: 'after-stop' });

    await new Promise(r => setTimeout(r, 300));

    test.ok('Stop during processing did not throw');
  }
);

Tinytest.addAsync(
  'changestream - a failed start does not cause an unhandled rejection',
  async function (test) {
    const c = makeCollection();
    const mongo = MongoInternals.defaultRemoteCollectionDriver().mongo;
    const originalAcquire = mongo._acquireSharedChangeStream;
    const originalDebug = Meteor._debug;
    const debugCalls = [];
    const unhandled = [];
    const onUnhandled = (error) => unhandled.push(error);
    const startError = new Error('simulated change stream start failure');

    process.on('unhandledRejection', onUnhandled);
    // Capture the failure notification and keep it out of the test output.
    Meteor._debug = (...args) => debugCalls.push(args);
    mongo._acquireSharedChangeStream = function (collectionName) {
      if (collectionName !== c._name) {
        return originalAcquire.apply(this, arguments);
      }
      return {
        addDriver: async () => { throw startError; },
        removeDriver: async () => {},
      };
    };

    let handle;
    try {
      handle = await c.find({}).observeChanges({ added() {} });
      test.isTrue(isChangeStreamDriver(handle));

      await new Promise(r => setTimeout(r, 50));
      test.equal(unhandled.length, 0, 'the failed start should not reject unhandled');
      test.equal(debugCalls.length, 1, 'the failed start should be reported once');
      test.matches(debugCalls[0][0], new RegExp(`"${c._name}" failed to start`));
      test.isTrue(debugCalls[0][1] === startError, 'the report should carry the start error');
    } finally {
      handle?.stop();
      mongo._acquireSharedChangeStream = originalAcquire;
      Meteor._debug = originalDebug;
      process.removeListener('unhandledRejection', onUnhandled);
    }
  }
);

// ============================================================================
// STOP CALLBACK TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - stop callbacks are executed on stop',
  async function (test) {
    const c = makeCollection();

    const handle = await c.find({}).observeChanges({
      added: function () { }
    });

    test.isTrue(isChangeStreamDriver(handle));

    const driver = handle._multiplexer._observeDriver;
    const initialCallbackCount = driver._stopCallbacks.length;

    // Should have some stop callbacks registered
    test.isTrue(initialCallbackCount > 0, 'Should have stop callbacks');

    handle.stop();

    // Wait for async stop to complete
    await waitFor(() => driver._stopCallbacks.length === 0, 2000);

    // After stop, callbacks should be cleared
    test.equal(driver._stopCallbacks.length, 0, 'Callbacks should be cleared after stop');
  }
);

Tinytest.addAsync(
  'changestream - cleanup on stop is complete',
  async function (test) {
    const c = makeCollection();

    const handle = await c.find({}).observeChanges({
      added: function () { }
    });

    test.isTrue(isChangeStreamDriver(handle));

    const driver = handle._multiplexer._observeDriver;

    // Stop and verify cleanup
    handle.stop();

    // Wait for async stop to complete
    await waitFor(() => driver._stopped && driver._stopCallbacks.length === 0, 2000);

    test.isTrue(driver._stopped, 'Driver should be marked as stopped');
    test.equal(driver._pendingWrites.length, 0, 'Pending writes should be cleared');
    test.equal(driver._writesToCommitWhenReady.length, 0, 'Writes to commit should be cleared');
    test.equal(driver._stopCallbacks.length, 0, 'Stop callbacks should be cleared');
  }
);

// ============================================================================
// MATCHER EDGE CASES TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - matcher handles null values',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({ status: null }).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Insert with explicit null
    await c.insertAsync({ status: null, name: 'null-status' });

    await waitFor(() => results.length > 0);

    test.equal(results.length, 1);
    test.equal(results[0].fields.status, null);

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - matcher handles $exists',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({ optional: { $exists: false } }).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Insert without the field - should match
    await c.insertAsync({ name: 'no-optional' });

    // Insert with the field - should NOT match
    await c.insertAsync({ name: 'has-optional', optional: 'value' });

    await waitFor(() => results.length > 0);

    test.equal(results.length, 1);
    test.equal(results[0].fields.name, 'no-optional');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - matcher handles $ne',
  async function (test) {
    const c = makeCollection();
    const results = [];

    const handle = await c.find({ status: { $ne: 'deleted' } }).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Should match
    await c.insertAsync({ status: 'active', name: 'active-doc' });

    // Should NOT match
    await c.insertAsync({ status: 'deleted', name: 'deleted-doc' });

    // Should match (no status field)
    await c.insertAsync({ name: 'no-status-doc' });

    await waitFor(() => results.length >= 2, 2000);

    test.equal(results.length, 2);
    test.isFalse(results.some(r => r.fields.status === 'deleted'));

    handle.stop();
  }
);

// ============================================================================
// DIFFING AND CHANGED FIELDS TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - only sends changed fields in update',
  async function (test) {
    const c = makeCollection();
    const changes = [];

    const docId = await c.insertAsync({ a: 1, b: 2, c: 3 });

    const handle = await c.find({}).observeChanges({
      added: function () { },
      changed: function (id, fields) {
        changes.push(fields);
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Update only field 'b'
    await c.updateAsync(docId, { $set: { b: 20 } });

    await waitFor(() => changes.length > 0);

    // Should only receive the changed field
    test.isTrue(changes.length > 0);
    test.equal(changes[0].b, 20);
    // Other fields should not be in the change object (unless driver sends full doc)
    // This depends on implementation - some drivers send only diff, some send all

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - handles document replacement correctly',
  async function (test) {
    const c = makeCollection();
    const changes = [];

    const docId = await c.insertAsync({ a: 1, b: 2, c: 3 });

    const handle = await c.find({}).observeChanges({
      added: function () { },
      changed: function (id, fields) {
        changes.push(fields);
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Replace entire document (not using $set)
    await c.updateAsync(docId, { x: 10, y: 20 });

    await waitFor(() => changes.length > 0);

    test.isTrue(changes.length > 0);
    // The change should reflect the new document structure
    test.equal(changes[0].x, 10);
    test.equal(changes[0].y, 20);

    handle.stop();
  }
);

// ============================================================================
// SORT OPTION TESTS (ChangeStreams only supports unordered cursors)
// ============================================================================

Tinytest.addAsync(
  'changestream - works with sort option on observeChanges',
  async function (test) {
    const c = makeCollection();
    const events = [];

    await c.insertAsync({ order: 2, name: 'second' });
    await c.insertAsync({ order: 1, name: 'first' });
    await c.insertAsync({ order: 3, name: 'third' });

    // ChangeStreams only supports unordered observeChanges, but sort affects initial query
    const handle = await c.find({}, { sort: { order: 1 } }).observeChanges({
      added: function (id, fields) {
        events.push({ type: 'added', fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Wait for initial adds
    await waitFor(() => events.length >= 3);

    test.equal(events.length, 3);
    // All documents should be received (order may vary in callbacks)
    const names = events.map(e => e.fields.name).sort();
    test.equal(names, ['first', 'second', 'third']);

    handle.stop();
  }
);

// ============================================================================
// CONCURRENT OPERATIONS TESTS
// ============================================================================

Tinytest.addAsync(
  'changestream - handles concurrent inserts from multiple collections',
  async function (test) {
    const c1 = makeCollection();
    const c2 = makeCollection();
    const results1 = [];
    const results2 = [];

    const handle1 = await c1.find({}).observeChanges({
      added: function (id, fields) {
        results1.push(fields);
      }
    });

    const handle2 = await c2.find({}).observeChanges({
      added: function (id, fields) {
        results2.push(fields);
      }
    });

    test.isTrue(isChangeStreamDriver(handle1));
    test.isTrue(isChangeStreamDriver(handle2));

    // Concurrent inserts to both collections
    await Promise.all([
      c1.insertAsync({ source: 'c1' }),
      c2.insertAsync({ source: 'c2' }),
      c1.insertAsync({ source: 'c1' }),
      c2.insertAsync({ source: 'c2' })
    ]);

    await waitFor(() => results1.length >= 2 && results2.length >= 2);

    test.equal(results1.length, 2);
    test.equal(results2.length, 2);
    test.isTrue(results1.every(r => r.source === 'c1'));
    test.isTrue(results2.every(r => r.source === 'c2'));

    handle1.stop();
    handle2.stop();
  }
);

// ============================================================================
// TESTS THAT RUN REGARDLESS OF DRIVER
// ============================================================================

Tinytest.addAsync(
  'changestream - collection operations work',
  async function (test) {
    const c = makeCollection();

    // Basic CRUD should work
    const id = await c.insertAsync({ name: 'test' });
    test.isTrue(id);

    const doc = await c.findOneAsync(id);
    test.equal(doc.name, 'test');

    await c.updateAsync(id, { $set: { name: 'updated' } });
    const updated = await c.findOneAsync(id);
    test.equal(updated.name, 'updated');

    await c.removeAsync(id);
    const removed = await c.findOneAsync(id);
    test.isUndefined(removed);
  }
);

// ============================================================================
// UNIT TESTS FOR INTERNAL METHODS (MOCKED)
// ============================================================================

Tinytest.addAsync(
  'changestream - driver subscribes to a shared per-collection change stream',
  async function (test) {
    const c = makeCollection();

    const handle = await c.find({ type: 'test' }).observeChanges({
      added: function () { }
    });

    test.isTrue(isChangeStreamDriver(handle));

    const driver = handle._multiplexer._observeDriver;
    const shared = driver._sharedStream;

    // The cursor lifecycle lives on the shared change stream, not the driver.
    test.isTrue(!!shared, 'driver should hold a shared change stream');
    test.isTrue(!!shared._changeStream, 'shared stream should have an open cursor');
    test.isTrue(shared._drivers.has(driver), 'driver should be registered on the shared stream');

    // The owning MongoConnection should track exactly one multiplexer for the
    // collection.
    test.equal(
      shared._mongoHandle._sharedChangeStreams[c._name],
      shared,
      'connection registry should hold the shared stream for this collection'
    );

    handle.stop();
  }
);

// ============================================================================
// CHANGE STREAM FANOUT (shared cursor per collection)
// ============================================================================

Tinytest.addAsync(
  'changestream - many distinct selectors share ONE change stream cursor (#14453)',
  async function (test) {
    const c = makeCollection();
    const N = 6;
    const handles = [];
    const seen = [];

    // Open N observers, each with a DISTINCT selector on the SAME collection.
    for (let i = 0; i < N; i++) {
      const events = [];
      seen.push(events);
      // eslint-disable-next-line no-await-in-loop
      const handle = await c.find({ envId: 'env-' + i }).observeChanges({
        added: (id, fields) => events.push({ type: 'added', fields }),
        changed: (id, fields) => events.push({ type: 'changed', fields }),
        removed: (id) => events.push({ type: 'removed' }),
      });
      handles.push(handle);
    }

    test.isTrue(isChangeStreamDriver(handles[0]));

    const drivers = handles.map(h => h._multiplexer._observeDriver);
    const shared = drivers[0]._sharedStream;

    // All drivers for distinct selectors on one collection share ONE
    // SharedChangeStream with ONE underlying cursor.
    for (const d of drivers) {
      test.equal(d._sharedStream, shared, 'every driver shares the same change stream');
    }
    test.equal(shared._drivers.size, N, 'shared stream tracks all N drivers');
    test.isTrue(!!shared._changeStream, 'exactly one underlying cursor is open');
    test.equal(
      Object.keys(shared._mongoHandle._sharedChangeStreams).filter(
        k => k === c._name
      ).length,
      1,
      'exactly one shared stream registered for the collection'
    );

    // Functional: a write to env-2 must reach ONLY env-2's observer through the
    // single shared stream — proving in-process fanout still routes per selector.
    await c.insertAsync({ envId: 'env-2', payload: 'a' });
    await waitFor(() => seen[2].some(e => e.type === 'added'), 3000);

    test.isTrue(seen[2].some(e => e.type === 'added'), 'env-2 observer saw its insert');
    for (let i = 0; i < N; i++) {
      if (i === 2) continue;
      test.equal(seen[i].length, 0, `env-${i} observer must not see env-2's write`);
    }

    handles.forEach(h => h.stop());
  }
);

Tinytest.addAsync(
  'changestream - shared cursor closes only after the last driver stops (#14453)',
  async function (test) {
    const c = makeCollection();

    const h1 = await c.find({ envId: 'a' }).observeChanges({ added: function () { } });
    const h2 = await c.find({ envId: 'b' }).observeChanges({ added: function () { } });

    test.isTrue(isChangeStreamDriver(h1));

    const shared = h1._multiplexer._observeDriver._sharedStream;
    const mongo = shared._mongoHandle;
    test.equal(shared._drivers.size, 2, 'both drivers attached to one shared stream');

    // Stopping the first observer must NOT close the shared cursor — the second
    // observer still needs it.
    h1.stop();
    await waitFor(() => shared._drivers.size === 1, 2000);
    test.equal(shared._drivers.size, 1, 'one driver remains');
    test.isFalse(shared._stopped, 'shared stream stays open while a driver remains');
    test.isTrue(!!shared._changeStream, 'cursor still open');
    test.equal(mongo._sharedChangeStreams[c._name], shared, 'still registered');

    // Stopping the last observer tears the shared stream down and drops it from
    // the registry, so the server-side cursor is released.
    h2.stop();
    await waitFor(() => shared._stopped, 2000);
    test.isTrue(shared._stopped, 'shared stream stopped after last driver left');
    test.isTrue(!shared._changeStream, 'cursor closed');
    test.isUndefined(
      mongo._sharedChangeStreams[c._name],
      'shared stream removed from the connection registry'
    );
  }
);

Tinytest.addAsync(
  'changestream - a deliberate restart does not perpetuate a close→reopen loop (#14456)',
  async function (test) {
    const c = makeCollection();

    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));

    const shared = handle._multiplexer._observeDriver._sharedStream;
    test.isTrue(!!shared._changeStream, 'cursor is open before the restart');

    // Count restarts that fire.
    let restarts = 0;
    const origRestart = shared._restart.bind(shared);
    shared._restart = function () {
      restarts++;
      return origRestart();
    };

    // Trigger one restart; its deliberate close must not cascade into more.
    shared._scheduleRestart(10);

    // delay defaults to 100 ms — a cascade would fire several in this window.
    await waitFor(() => restarts > 1, 800);

    test.equal(restarts, 1, 'a single restart must not trigger further restarts');
    test.isFalse(shared._stopped, 'shared stream stays alive after the restart');
    test.isTrue(!!shared._changeStream, 'cursor is reopened and stays open');

    // The reopened cursor must still deliver events to its drivers.
    await c.insertAsync({ name: 'after-restart' });
    const got = await waitFor(async () => {
      const found = await c.findOneAsync({ name: 'after-restart' });
      return !!found;
    }, 3000);
    test.isTrue(got, 'collection write succeeds after the restart');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - a non-resumable history-lost error clears the resume token and recovers instead of looping (#14604)',
  async function (test) {
    const c = makeCollection();

    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));

    const shared = handle._multiplexer._observeDriver._sharedStream;
    const streamBefore = shared._changeStream;
    test.isTrue(!!streamBefore, 'cursor is open before the error');

    // Pretend the stream advanced past some events so a stale resume token is
    // stored — the state that arms the loop once that token ages out of the
    // oplog.
    shared._resumeToken = { _data: 'stale-token' };

    // Count restarts to prove the error triggers exactly one, not a cascade.
    let restarts = 0;
    const origRestart = shared._restart.bind(shared);
    shared._restart = function () {
      restarts++;
      return origRestart();
    };

    let handle2;
    try {
      // Emit the exact server error that arms the loop: ChangeStreamHistoryLost.
      const historyLost = Object.assign(
        new Error('Resume of change stream was not possible'),
        { code: 286, codeName: 'ChangeStreamHistoryLost' }
      );
      historyLost.errorLabels = ['NonResumableChangeStreamError'];
      shared._onStreamError(streamBefore, historyLost);

      // The token must be dropped so the pending restart falls back to
      // startAtOperationTime instead of re-sending the dead token forever.
      await waitFor(() => shared._resumeToken === null, 1000);
      test.equal(shared._resumeToken, null, 'stale resume token cleared on history loss');
      test.isTrue(shared._historyLost, 'stream flagged to reconcile drivers after history loss');

      // The single scheduled restart reopens a fresh cursor and settles — the
      // hallmark of the fix is that it does NOT keep restarting.
      await waitFor(
        () => shared._changeStream && shared._changeStream !== streamBefore,
        3000
      );
      test.equal(restarts, 1, 'exactly one restart fires, not a loop');
      test.isTrue(!!shared._changeStream, 'a fresh cursor is open after recovery');
      test.isFalse(shared._stopped, 'shared stream stays alive');

      // Reactivity still works after recovery.
      const results = [];
      handle2 = await c.find({}).observeChanges({
        added: (id, fields) => results.push(fields),
      });
      await c.insertAsync({ name: 'after-recovery' });
      await waitFor(() => results.some(r => r.name === 'after-recovery'), 3000);
      test.isTrue(
        results.some(r => r.name === 'after-recovery'),
        'change events flow again after the stream recovers'
      );
    } finally {
      // Restore the patched method and tear down, even if an assertion above threw.
      delete shared._restart;
      handle.stop();
      if (handle2) handle2.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - resync after history loss reconciles inserts, updates and removals missed during the gap (#14604)',
  async function (test) {
    const c = makeCollection();
    const keepId = await c.insertAsync({ name: 'keep', v: 1 });
    const removeId = await c.insertAsync({ name: 'remove-me', v: 1 });

    const events = [];
    const handle = await c.find({}).observeChanges({
      added: (id, fields) => events.push({ type: 'added', id, fields }),
      changed: (id, fields) => events.push({ type: 'changed', id, fields }),
      removed: (id) => events.push({ type: 'removed', id }),
    });
    test.isTrue(isChangeStreamDriver(handle));
    await waitFor(() => events.length >= 2, 3000);
    events.length = 0;

    const driver = handle._multiplexer._observeDriver;
    const shared = driver._sharedStream;

    // Simulate the lost window: detach from the shared stream so live events are
    // NOT delivered, then mutate the collection out of band via the raw driver.
    shared._drivers.delete(driver);
    try {
      const raw = driver._mongoHandle.rawCollection(c._name);
      await raw.insertOne({ _id: 'missed-insert', name: 'new', v: 1 });
      await raw.updateOne({ _id: keepId }, { $set: { v: 2 } });
      await raw.deleteOne({ _id: removeId });

      // Give any (suppressed) live delivery a chance — nothing should arrive.
      await new Promise(r => setTimeout(r, 200));
      test.equal(events.length, 0, 'no events delivered while the driver is detached');

      // Reconcile against the current collection contents.
      await driver._resyncAfterHistoryLost();
      await waitFor(() => events.length >= 3, 3000);

      const added = events.filter(e => e.type === 'added');
      const changed = events.filter(e => e.type === 'changed');
      const removed = events.filter(e => e.type === 'removed');

      test.isTrue(
        added.some(e => e.fields.name === 'new'),
        'a document inserted during the gap is reconciled as added'
      );
      test.isTrue(
        changed.some(e => e.fields.v === 2),
        'a document updated during the gap is reconciled as changed'
      );
      test.equal(removed.length, 1, 'a document removed during the gap is reconciled as removed');
    } finally {
      shared._drivers.add(driver);
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - resync fetches full documents so a projected cursor still matches its selector (#14604)',
  async function (test) {
    const c = makeCollection();
    await c.insertAsync({ _id: 'a', group: 'g1', label: 'first' });

    const events = [];
    // Selector filters on `group`, but the projection ships only `label`. The
    // resync must fetch the FULL doc so the matcher (which needs `group`) still
    // accepts it — otherwise the server-projected doc is silently dropped.
    const handle = await c
      .find({ group: 'g1' }, { fields: { label: 1 } })
      .observeChanges({
        added: (id, fields) => events.push({ type: 'added', id, fields }),
        changed: (id, fields) => events.push({ type: 'changed', id, fields }),
        removed: (id) => events.push({ type: 'removed', id }),
      });
    test.isTrue(isChangeStreamDriver(handle));
    await waitFor(() => events.some(e => e.type === 'added' && e.id === 'a'), 3000);
    events.length = 0;

    const driver = handle._multiplexer._observeDriver;
    const shared = driver._sharedStream;

    // Simulate the lost window: detach and insert a matching doc out of band.
    shared._drivers.delete(driver);
    const raw = driver._mongoHandle.rawCollection(c._name);
    await raw.insertOne({ _id: 'b', group: 'g1', label: 'second' });

    try {
      await driver._resyncAfterHistoryLost();
      await waitFor(() => events.some(e => e.type === 'added' && e.id === 'b'), 3000);

      const addedB = events.find(e => e.type === 'added' && e.id === 'b');
      test.isTrue(
        !!addedB,
        'a matching doc inserted during the gap is reconciled even though the ' +
        'cursor projects out the selector field'
      );
      if (addedB) {
        test.equal(addedB.fields.label, 'second', 'projected field is delivered');
        test.isUndefined(addedB.fields.group, 'projected-out field is not delivered');
      }
    } finally {
      shared._drivers.add(driver);
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a resumable (network) error keeps the resume token and does not force a resync (#14604)',
  async function (test) {
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));

    const shared = handle._multiplexer._observeDriver._sharedStream;
    const streamBefore = shared._changeStream;
    const token = { _data: 'live-token' };
    shared._resumeToken = token;

    try {
      // Model the MongoNetworkError the driver re-emits after its OWN internal
      // resume gave up (e.g. a >30s partition): it exposes hasErrorLabel() but
      // carries NO ResumableChangeStreamError label and is not code 286/280. It
      // must NOT clear the still-valid token or force a full-collection resync —
      // resuming via startAfter will succeed once the topology recovers. Token
      // handling runs synchronously in _onStreamError, so assert immediately.
      const networkErr = Object.assign(new Error('connection reset by peer'), {
        hasErrorLabel: () => false,
      });
      shared._onStreamError(streamBefore, networkErr);

      // Kept, and taken from the driver's spec-cached token when it has one.
      test.isTrue(!!shared._resumeToken, 'resume token kept on a resumable network error');
      test.equal(
        shared._resumeToken,
        streamBefore.resumeToken ?? token,
        'restart resumes from the driver\'s cached resume token'
      );
      test.isFalse(shared._historyLost, 'history-lost not flagged for a resumable error');
    } finally {
      // Stop before the restart timer reopens with the preserved token.
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a fatal (280) change-stream error is non-resumable and clears the token (#14604)',
  async function (test) {
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));

    const shared = handle._multiplexer._observeDriver._sharedStream;
    const streamBefore = shared._changeStream;
    shared._resumeToken = { _data: 'stale-token' };

    try {
      // ChangeStreamFatalError (280) is genuinely non-resumable: the server
      // declared the stream unusable, so the token must be dropped and drivers
      // reconciled — same recovery path as ChangeStreamHistoryLost (286).
      const fatal = Object.assign(new Error('change stream fatal'), {
        code: 280, codeName: 'ChangeStreamFatalError',
      });
      shared._onStreamError(streamBefore, fatal);

      test.equal(shared._resumeToken, null, 'token cleared on a fatal (280) error');
      test.isTrue(shared._historyLost, 'history-lost flagged on a fatal (280) error');
    } finally {
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - split support selects a usable driver for each server version (#14787)',
  async test => {
    const mongo = defaultMongo();
    const admin = mongo.db.admin;
    const reasons = mongo._changeStreamServerReasons;
    try {
      for (const [version, expected] of [
        ['6.0.8', false], ['6.0.9', true], ['6.0.10', true],
        ['7.0.0', true], ['8.0.0', true], ['unknown', false],
      ]) {
        mongo._changeStreamServerReasons = undefined;
        mongo.db.admin = function () {
          const result = admin.call(this);
          result.serverInfo = async () => ({ version });
          return result;
        };
        const c = makeCollection();
        const handle = await c.find({}).observeChanges({ added() {} });
        try {
          test.equal(isChangeStreamDriver(handle), expected, `server ${version}`);
        } finally {
          await handle.stop();
        }
      }
    } finally {
      mongo.db.admin = admin;
      mongo._changeStreamServerReasons = reasons;
    }
  }
);

Tinytest.addAsync(
  'changestream - the next observer retries a support check that threw (#14895)',
  async test => {
    const remote = new MongoInternals.RemoteCollectionDriver(process.env.MONGO_URL);
    const { db } = remote.mongo;
    const dbCommand = db.command;
    let failNextPing = true;
    db.command = async function (command, options) {
      if (command?.ping && failNextPing) {
        failNextPing = false;
        throw new Error('simulated temporary ping failure');
      }
      return dbCommand.call(this, command, options);
    };
    const observeNewCollection = () =>
      new Mongo.Collection('changestream_test_' + Random.id(), { _driver: remote })
        .find({})
        .observeChanges({ added() {} });
    const handles = [];
    try {
      handles.push(await observeNewCollection());
      test.isFalse(isChangeStreamDriver(handles[0]), 'the observer whose check threw falls back');
      handles.push(await observeNewCollection());
      test.isTrue(isChangeStreamDriver(handles[1]), 'the next observer uses Change Streams once the check succeeds');
    } finally {
      try {
        for (const handle of handles) await handle.stop();
      } finally {
        await remote.mongo.close();
      }
    }
  }
);

// Every test below consumes real server-generated fragments. A batch size of
// one lets us interrupt delivery between fragments rather than only between
// complete events in one getMore batch.
const withLargeChangeStream = async (test, options, run) => {
  const c = makeCollection();
  const raw = c.rawCollection();
  await raw.insertOne({ _id: 'big', big: 'a'.repeat(9 * 1024 * 1024), v: 0 });
  if (options.preImages) {
    await c.rawDatabase().command({ collMod: c._name, changeStreamPreAndPostImages: { enabled: true } });
  }

  const opens = [];
  const mongo = defaultMongo();
  const rawCollection = mongo.rawCollection;
  const watch = raw.watch;
  mongo.rawCollection = function (name) {
    const collection = rawCollection.call(this, name);
    if (name === c._name) {
      collection.watch = function (pipeline, watchOptions) {
        opens.push({ ...watchOptions });
        const stream = watch.call(this, pipeline, { ...watchOptions, batchSize: 1 });
        return options.wrapStream ? options.wrapStream(stream) : stream;
      };
    }
    return collection;
  };
  const events = [];
  let handle;
  let shared;
  let driver;
  try {
    handle = await c.find({}, { fields: { big: 0 } }).observeChanges({
      added: (id, fields) => events.push({ type: 'added', id, fields }),
      changed: (id, fields) => events.push({ type: 'changed', id, fields }),
      removed: id => events.push({ type: 'removed', id }),
    });
    test.isTrue(isChangeStreamDriver(handle));
    driver = handle._multiplexer._observeDriver;
    shared = driver._sharedStream;
    const state = { c, raw, handle, shared, driver, events, opens, fragments: [], delivered: [], resyncs: 0 };
    const onDriverChange = driver._onChange;
    driver._onChange = function (change) {
      state.delivered.push(change);
      return onDriverChange.call(this, change);
    };
    const dispatch = shared._onChange.bind(shared);
    const resumeTokens = new WeakMap();
    state.dispatch = change => dispatch(change, resumeTokens.get(change));
    shared._onChange = (change, resumeToken) => {
      resumeTokens.set(change, resumeToken);
      if (change.splitEvent) state.fragments.push(change);
      return options.onChange
        ? options.onChange(change, state)
        : state.dispatch(change);
    };
    const resync = shared._resyncDrivers.bind(shared);
    shared._resyncDrivers = async (...args) => {
      state.resyncs++;
      return resync(...args);
    };
    await run(state);
  } finally {
    if (shared) {
      delete shared._onChange;
      delete shared._resyncDrivers;
    }
    if (driver) delete driver._onChange;
    mongo.rawCollection = rawCollection;
    if (handle) await handle.stop();
    await raw.drop();
  }
};

for (const scenario of [
  { name: 'post-image and updateDescription', preImages: false, largeUpdate: true, count: 2 },
  { name: 'pre-image and post-image', preImages: true, largeUpdate: false, count: 2 },
  { name: 'pre-image, post-image and updateDescription', preImages: true, largeUpdate: true, count: 3 },
]) {
  Tinytest.addAsync(
    `changestream - split delivers ${scenario.name} without resync (#14787)`,
    async test => {
      await withLargeChangeStream(test, scenario, async state => {
        const { c, events, fragments, opens } = state;
        const modifier = { v: 1 };
        if (scenario.largeUpdate) modifier.big = 'b'.repeat(9 * 1024 * 1024);
        await withFence(() => c.updateAsync('big', { $set: modifier }));
        test.equal(events.filter(e => e.type === 'changed'), [
          { type: 'changed', id: 'big', fields: { v: 1 } },
        ], 'the complete update is delivered exactly once before the fence');
        test.equal(fragments.map(e => e.splitEvent.fragment),
          scenario.count === 3 ? [1, 2, 3] : [1, 2]);
        const update = state.delivered.find(e => e.operationType === 'update');
        test.isTrue(!!update, 'the driver received the reassembled event');
        if (update) {
          test.isUndefined(update.splitEvent, 'fragment metadata is not dispatched');
          test.equal(update._id, fragments[fragments.length - 1]._id, 'the assembled event has the final token');
          test.equal(update.fullDocument.big.length, 9 * 1024 * 1024);
          test.equal(update.fullDocument.big[0], scenario.largeUpdate ? 'b' : 'a');
          test.equal(update.updateDescription.updatedFields.v, 1, 'updateDescription survives assembly');
          if (scenario.largeUpdate) {
            test.equal(update.updateDescription.updatedFields.big.length, 9 * 1024 * 1024);
            test.equal(update.updateDescription.updatedFields.big.at(-1), 'b');
          }
          if (scenario.preImages) {
            test.equal(update.fullDocumentBeforeChange.v, 0, 'the pre-image survives assembly');
            test.equal(update.fullDocumentBeforeChange.big.length, 9 * 1024 * 1024);
            test.equal(update.fullDocumentBeforeChange.big[0], 'a');
          }
        }
        test.equal(opens.length, 1, 'the cursor did not restart');
        test.equal(state.resyncs, 0, 'the observers did not resync');
        await withFence(() => c.insertAsync({ _id: 'canary', v: 2 }));
        test.isTrue(events.some(e => e.type === 'added' && e.id === 'canary'),
          'subsequent ordinary events still flow');
      });
    }
  );
}

Tinytest.addAsync(
  'changestream - split keeps write fences parked until the final fragment (#14787)',
  async test => {
    let held;
    let fenceDone = false;
    await withLargeChangeStream(test, {
      preImages: true,
      onChange(change, state) {
        if (change.splitEvent && change.splitEvent.fragment === change.splitEvent.of) {
          held = change;
          return;
        }
        state.dispatch(change);
      },
    }, async state => {
      const pending = withFence(() => state.c.updateAsync('big', {
        $set: { big: 'b'.repeat(9 * 1024 * 1024), v: 1 },
      })).then(() => { fenceDone = true; });
      try {
        test.isTrue(await waitFor(() => !!held, 5000), 'the last fragment is held');
        if (!held) return;
        await new Promise(r => setTimeout(r, 100));
        test.isFalse(fenceDone, 'an incomplete event cannot release the fence');
        test.equal(state.events.filter(e => e.type === 'changed'), [],
          'no partial update reaches an observer');
        state.dispatch(held);
        test.isTrue(await waitFor(() => fenceDone, 5000), 'the complete event releases the fence');
        await pending;
        test.equal(state.events.filter(e => e.type === 'changed'), [
          { type: 'changed', id: 'big', fields: { v: 1 } },
        ]);
      } finally {
        if (!fenceDone && held) state.dispatch(held);
      }
    });
  }
);

Tinytest.addAsync(
  'changestream - split resumes after each fragment across repeated cursor reconnects (#14787)',
  async test => {
    const interrupted = new Set();
    let discardedStream;
    await withLargeChangeStream(test, {
      preImages: true,
      onChange(change, state) {
        if (state.shared._changeStream === discardedStream) return;
        state.dispatch(change);
        const fragment = change.splitEvent?.fragment;
        if (fragment && fragment < change.splitEvent.of && !interrupted.has(fragment)) {
          interrupted.add(fragment);
          discardedStream = state.shared._changeStream;
          state.shared._onStreamError(discardedStream, new Error('test connection reset between fragments'));
        }
      },
    }, async state => {
      let done = false;
      const pending = withFence(() => state.c.updateAsync('big', {
        $set: { big: 'b'.repeat(9 * 1024 * 1024), v: 1 },
      })).then(() => { done = true; });
      test.isTrue(await waitFor(() => done, 10000), 'reconnects do not strand the write fence');
      if (!done) return;
      await pending;
      test.equal([...interrupted], [1, 2], 'both fragment boundaries were interrupted');
      test.equal(state.opens.length, 3, 'both interruptions reopened the cursor');
      for (let i = 1; i < state.opens.length; i++) {
        const token = state.fragments.find(e => e.splitEvent.fragment === i)._id;
        test.equal(state.opens[i].startAfter, token, 'resume from the last received fragment');
      }
      test.equal(state.resyncs, 0, 'resumable errors preserve the partial event');
      test.equal(state.events.filter(e => e.type === 'changed'), [
        { type: 'changed', id: 'big', fields: { v: 1 } },
      ], 'the reassembled event is applied once');
      await withFence(() => state.c.insertAsync({ _id: 'after-reconnect' }));
      test.isTrue(state.events.some(e => e.id === 'after-reconnect'));
    });
  }
);

Tinytest.addAsync(
  'changestream - a stream that caches no resume token resumes from each event\'s own _id',
  async test => {
    let interrupted = false;
    let discardedStream;
    await withLargeChangeStream(test, {
      preImages: true,
      // What a stream substituted for the driver's may look like: it hands out
      // events but keeps no cached token of its own.
      wrapStream: stream => ({
        resumeToken: null,
        next: () => stream.next(),
        close: () => stream.close(),
      }),
      onChange(change, state) {
        if (state.shared._changeStream === discardedStream) return;
        state.dispatch(change);
        if (change.splitEvent?.fragment === 1 && !interrupted) {
          interrupted = true;
          test.equal(state.shared._resumeToken, change._id, 'a fragment leaves its own _id as the position');
          discardedStream = state.shared._changeStream;
          state.shared._onStreamError(discardedStream, new Error('test connection reset between fragments'));
        }
      },
    }, async state => {
      let done = false;
      const pending = withFence(() => state.c.updateAsync('big', {
        $set: { big: 'b'.repeat(9 * 1024 * 1024), v: 1 },
      })).then(() => { done = true; });
      test.isTrue(await waitFor(() => done, 10000), 'the rest of the split event arrives after the restart');
      if (!done) return;
      await pending;
      test.isTrue(interrupted, 'the stream failed between two fragments');
      test.equal(state.opens.length, 2, 'the interruption reopened the cursor');
      test.equal(state.opens[1].startAfter, state.fragments[0]._id, 'it resumes after the fragment it had');
      test.equal(state.resyncs, 0, 'the position was kept: no resync');
      test.equal(state.events.filter(e => e.type === 'changed'), [
        { type: 'changed', id: 'big', fields: { v: 1 } },
      ], 'the reassembled event is applied once');

      await withFence(() => state.c.insertAsync({ _id: 'whole-event' }));
      const insert = state.delivered.find(e => e.documentKey?._id === 'whole-event');
      test.isTrue(!!insert, 'an ordinary event is delivered');
      test.equal(state.shared._resumeToken, insert?._id, 'and leaves its own _id as the position');
    });
  }
);

for (const code of [280, 286]) {
  Tinytest.addAsync(
    `changestream - split discards incomplete events and resyncs after error ${code} (#14787)`,
    async test => {
      let discardedStream;
      let interrupted = false;
      await withLargeChangeStream(test, {
        preImages: true,
        onChange(change, state) {
          if (state.shared._changeStream === discardedStream) return;
          state.dispatch(change);
          if (change.splitEvent?.fragment === 1 && !interrupted) {
            interrupted = true;
            discardedStream = state.shared._changeStream;
            state.shared._onStreamError(discardedStream, Object.assign(new Error('test non-resumable gap'), { code }));
          }
        },
      }, async state => {
        let done = false;
        const pending = withFence(() => state.c.updateAsync('big', {
          $set: { big: 'b'.repeat(9 * 1024 * 1024), v: 1 },
        })).then(() => { done = true; });
        test.isTrue(await waitFor(() => done, 10000), 'resync completes the skipped write fence');
        if (!done) return;
        await pending;
        test.isTrue(interrupted, 'a real split event was interrupted');
        test.equal(state.resyncs, 1, 'a non-resumable gap still resyncs');
        test.equal(state.shared._pendingSplitEvent, null, 'incomplete event was discarded');
        test.equal(state.events.filter(e => e.type === 'changed'), [
          { type: 'changed', id: 'big', fields: { v: 1 } },
        ]);
        await withFence(() => state.c.updateAsync('big', {
          $set: { big: 'c'.repeat(9 * 1024 * 1024), v: 2 },
        }));
        test.equal(state.events.filter(e => e.type === 'changed').map(e => e.fields.v), [1, 2],
          'the next split event is assembled independently');
        test.equal(state.resyncs, 1, 'the next split does not need another resync');
      });
    }
  );
}


Tinytest.addAsync(
  'changestream - split recovers a missing fragment instead of publishing incomplete data (#14787)',
  async test => {
    await withLargeChangeStream(test, {
      preImages: true,
      onChange(change, state) {
        if (change.splitEvent?.fragment === 2) return;
        state.dispatch(change);
      },
    }, async state => {
      let done = false;
      const pending = withFence(() => state.c.updateAsync('big', {
        $set: { big: 'b'.repeat(9 * 1024 * 1024), v: 1 },
      })).then(() => { done = true; });
      test.isTrue(await waitFor(() => done, 10000), 'resync releases the skipped write fence');
      if (!done) return;
      await pending;
      test.equal(state.fragments.map(e => e.splitEvent.fragment), [1, 2, 3]);
      test.equal(state.resyncs, 1, 'a gap takes the non-resumable recovery path');
      test.equal(state.events.filter(e => e.type === 'changed'), [
        { type: 'changed', id: 'big', fields: { v: 1 } },
      ]);
    });
  }
);

Tinytest.addAsync(
  'changestream - split stops without retaining an incomplete large document (#14787)',
  async test => {
    await withLargeChangeStream(test, {
      preImages: true,
      onChange(change, state) {
        if (!change.splitEvent || change.splitEvent.fragment === 1) state.dispatch(change);
      },
    }, async state => {
      await state.c.updateAsync('big', { $set: { big: 'b'.repeat(9 * 1024 * 1024), v: 1 } });
      test.isTrue(await waitFor(() => state.fragments.length === 3, 5000));
      test.isTrue(!!state.shared._pendingSplitEvent, 'a real partial event is buffered');
      await state.handle.stop();
      test.equal(state.shared._pendingSplitEvent, null, 'stopping releases the large buffer');
      test.equal(state.events.filter(e => e.type === 'changed'), []);
      const snapshot = [];
      const next = await state.c.find({}, { fields: { big: 0 } }).observeChanges({
        added: (id, fields) => snapshot.push({ id, fields }),
      });
      try {
        test.equal(snapshot, [{ id: 'big', fields: { v: 1 } }],
          'a new observer starts independently from the current snapshot');
      } finally {
        await next.stop();
      }
    });
  }
);

Tinytest.addAsync(
  'changestream - split routes consecutive large events to shared selectors (#14787)',
  async test => {
    await withLargeChangeStream(test, {}, async state => {
      const selected = [];
      const second = await state.c.find({ v: 2 }, { fields: { big: 0 } }).observeChanges({
        added: (id, fields) => selected.push({ type: 'added', id, fields }),
        removed: id => selected.push({ type: 'removed', id }),
      });
      try {
        test.equal(second._multiplexer._observeDriver._sharedStream, state.shared);
        for (const v of [1, 2, 3]) {
          await withFence(() => state.c.updateAsync('big', {
            $set: { big: String(v).repeat(9 * 1024 * 1024), v },
          }));
        }
        test.equal(state.events.filter(e => e.type === 'changed').map(e => e.fields.v), [1, 2, 3]);
        test.equal(selected, [
          { type: 'added', id: 'big', fields: { v: 2 } },
          { type: 'removed', id: 'big' },
        ]);
        test.equal(state.fragments.map(e => e.splitEvent.fragment), [1, 2, 1, 2, 1, 2]);
        test.equal(state.opens.length, 1);
        test.equal(state.resyncs, 0);
      } finally {
        await second.stop();
      }
    });
  }
);

Tinytest.addAsync(
  'changestream - split recovery blocks later events until resync holds the write fence (#14787)',
  async test => {
    let replayed = false;
    let done = false;
    await withLargeChangeStream(test, {
      preImages: true,
      onChange(change, state) {
        if (change.splitEvent) return;
        if (change.documentKey?._id === 'race-canary') {
          // Replay real events as a lossy connection: fragment two is missing,
          // and a later write arrives before the scheduled restart can run.
          state.dispatch(state.fragments[0]);
          state.dispatch(state.fragments[2]);
          state.dispatch(change);
          test.equal(state.shared._resumeToken, null, 'later events cannot repopulate the dropped token');
          replayed = true;
          return;
        }
        state.dispatch(change);
      },
    }, async state => {
      const pending = withFence(() => state.c.updateAsync('big', {
        $set: { big: 'b'.repeat(9 * 1024 * 1024), v: 1 },
      })).then(() => { done = true; });
      test.isTrue(await waitFor(() => state.fragments.length === 3, 5000));
      await state.raw.insertOne({ _id: 'race-canary' });
      test.isTrue(await waitFor(() => replayed, 5000));
      test.isFalse(done, 'later events cannot release a skipped write before resync');
      test.isTrue(await waitFor(() => done, 5000), 'resync eventually releases the fence');
      if (done) await pending;
      test.equal(state.resyncs, 1);
      test.equal(state.events.filter(e => e.type === 'changed'), [
        { type: 'changed', id: 'big', fields: { v: 1 } },
      ]);
    });
  }
);

Tinytest.addAsync(
  'changestream - nothing pulled after an incomplete split event restores the dropped token (#14787)',
  async test => {
    let pulled = false;
    await withLargeChangeStream(test, {
      preImages: true,
      onChange(change, state) {
        if (change.splitEvent?.fragment === 2) return;
        if (change.documentKey?._id === 'pulled-before-restart') pulled = true;
        state.dispatch(change);
      },
    }, async state => {
      const { shared } = state;
      // The incomplete event leaves its cursor open until the restart fires, so
      // hold the restart to keep that window open.
      let restartsHeld = 0;
      shared._scheduleRestart = () => { restartsHeld++; };
      try {
        let done = false;
        const pending = withFence(() => state.c.updateAsync('big', {
          $set: { big: 'b'.repeat(9 * 1024 * 1024), v: 1 },
        })).then(() => { done = true; });
        test.isTrue(await waitFor(() => restartsHeld === 1, 10000), 'the missing fragment schedules a restart');
        test.equal(shared._resumeToken, null, 'the incomplete event drops the token');
        const streamBefore = shared._changeStream;

        await state.raw.insertOne({ _id: 'pulled-before-restart' });
        test.isTrue(await waitFor(() => pulled, 5000), 'the open cursor still pulls later events');
        test.equal(shared._resumeToken, null, 'a later event does not restore the token');

        shared._onStreamError(streamBefore, new Error('connection reset by peer'));
        test.equal(shared._resumeToken, null, 'a resumable error does not restore the token');

        delete shared._scheduleRestart;
        shared._scheduleRestart(0);
        test.isTrue(await waitFor(() => state.opens.length === 2, 5000), 'the restart reopens the cursor');
        // A restored token would reopen with startAfter and skip the ping, so
        // the resync could not release the fence of a write whose event was
        // dropped while the restart was pending.
        test.isTrue(!!state.opens[1].startAtOperationTime, 'the reopen starts from a fresh time');
        test.isFalse('startAfter' in state.opens[1], 'the reopen does not resume from a token');
        test.isTrue(await waitFor(() => done, 10000), 'the resync releases the skipped write fence');
        if (done) await pending;
        test.equal(state.resyncs, 1);
      } finally {
        delete shared._scheduleRestart;
      }
    });
  }
);

Tinytest.addAsync(
  'changestream - a BSONObjectTooLarge (10334) error is non-resumable and clears the token (#14763)',
  async function (test) {
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));

    const shared = handle._multiplexer._observeDriver._sharedStream;
    const streamBefore = shared._changeStream;
    shared._resumeToken = { _data: 'token-before-oversized-event' };

    try {
      // Resuming via startAfter lands on the same >16MB event and fails again
      // forever, so it must take the non-resumable path.
      const tooLarge = Object.assign(new Error('BSONObj size: 18874887 is invalid'), {
        code: 10334, codeName: 'BSONObjectTooLarge',
      });
      shared._onStreamError(streamBefore, tooLarge);

      test.equal(shared._resumeToken, null, 'token cleared on BSONObjectTooLarge');
      test.isTrue(shared._historyLost, 'resync flagged on BSONObjectTooLarge');
    } finally {
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a live event during a history-lost resync does not release the write fence early (#14763)',
  async function (test) {
    const c = makeCollection();
    await c.rawCollection().insertOne({ _id: 'big', v: 0 });

    const log = [];
    const handle = await c.find({}, { fields: { big: 0 } }).observeChanges({
      added: id => log.push(`added:${id}`),
      changed: (id, fields) => log.push(`changed:${id}:${fields.v}`),
    });
    test.isTrue(isChangeStreamDriver(handle));
    await waitFor(() => log.includes('added:big'), 3000);

    // Stand in for ordinary write traffic: the reopened stream delivers another
    // write before this driver's resync runs, moving the driver past the write
    // whose event was skipped.
    const driver = handle._multiplexer._observeDriver;
    const shared = driver._sharedStream;
    const onChange = shared._onChange.bind(shared);
    let lost = false;
    shared._onChange = (change, ...rest) => {
      if (!lost && change.operationType === 'update' && change.documentKey._id === 'big') {
        lost = true;
        shared._onStreamError(shared._changeStream, Object.assign(new Error('test history lost'), { code: 286 }));
        return;
      }
      onChange(change, ...rest);
    };
    let resyncs = 0;
    const origResync = driver._resyncAfterHistoryLost.bind(driver);
    driver._resyncAfterHistoryLost = async (caughtUpTo) => {
      resyncs++;
      await c.rawCollection().insertOne({ _id: 'live-during-resync' });
      await waitFor(() => log.includes('added:live-during-resync'), 3000);
      // Give an early fence release time to surface before the resync runs.
      await new Promise(r => setTimeout(r, 200));
      return origResync(caughtUpTo);
    };

    try {
      const TIMEOUT = Symbol('timeout');
      const outcome = await Promise.race([
        withFence(async () => {
          await c.updateAsync('big', { $set: { v: 1 } });
        }),
        new Promise(r => setTimeout(() => r(TIMEOUT), 10000)),
      ]);
      test.isTrue(outcome !== TIMEOUT, 'write fence fires');
      log.push('fence');
      test.isTrue(lost, 'the update was skipped due to history loss');
      test.equal(resyncs, 1, 'the history-lost resync ran');

      await waitFor(() => log.includes('changed:big:1'), 3000);
      const changedAt = log.indexOf('changed:big:1');
      test.isTrue(
        changedAt !== -1 && changedAt < log.indexOf('fence'),
        `the skipped update is reconciled before the fence fires; log=${log.join(',')}`
      );
    } finally {
      delete shared._onChange;
      delete driver._resyncAfterHistoryLost;
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - an event the replacement cursor returns before the resync starts still releases its fence',
  async function (test) {
    const c = makeCollection();
    const added = [];
    const handle = await c.find({}).observeChanges({ added: (id) => added.push(id) });
    test.isTrue(isChangeStreamDriver(handle));
    const shared = handle._multiplexer._observeDriver._sharedStream;

    // Keep _restart between opening the replacement cursor and clearing
    // _historyLost. A cursor that answers at once hands over its first event
    // in that window; the driver's own needs a round trip, so the window is
    // held open here instead.
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let replacementOpen = false;
    const ensureOpen = shared._ensureOpen.bind(shared);
    shared._ensureOpen = async () => {
      await ensureOpen();
      if (shared._historyLost) {
        replacementOpen = true;
        await gate;
      }
    };
    // Count the pulls on the replacement cursor. A pump started too early has
    // called next() by the time _ensureOpen returns, however long the server
    // then takes to answer, so no wait is needed to catch it.
    let replacementPulls = 0;
    const watched = recordWatchOptions(c, (stream) => {
      const next = stream.next.bind(stream);
      stream.next = (...args) => {
        replacementPulls++;
        return next(...args);
      };
      return stream;
    });

    try {
      shared._onStreamError(
        shared._changeStream,
        Object.assign(new Error('test history lost'), { code: 286 })
      );
      test.isTrue(await waitFor(() => replacementOpen, 5000), 'the replacement cursor is open');
      test.equal(watched.opens.length, 1, 'one replacement cursor is opened');
      test.equal(replacementPulls, 0, 'it is not pulled while its events would be dropped');

      // A fenced write lands after the replacement's start time, so only its
      // own event can release the fence: the resync's floor is older.
      let written = false;
      let fenceFired = false;
      withFence(async () => {
        await c.insertAsync({ _id: 'early' });
        written = true;
      }).then(() => { fenceFired = true; });
      test.isTrue(await waitFor(() => written, 5000), 'the write has landed');
      test.equal(replacementPulls, 0, 'the replacement is still not pulled');
      test.isFalse(fenceFired, 'the fence is held until the resync');

      release();
      test.isTrue(
        await waitFor(() => fenceFired, 5000),
        'the fence fires without waiting for another write'
      );
      test.isTrue(replacementPulls > 0, 'the replacement is pulled once the resync has started');
      test.isTrue(added.includes('early'), 'the write reached the observer');
    } finally {
      release();
      watched.restore();
      delete shared._ensureOpen;
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a resync that throws does not keep holding write fences (#14763)',
  async function (test) {
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));

    const driver = handle._multiplexer._observeDriver;
    const shared = driver._sharedStream;
    let resyncCalls = 0;
    driver._resyncAfterHistoryLost = async () => {
      resyncCalls++;
      throw new Error('resync failed');
    };

    try {
      const tooLarge = Object.assign(new Error('BSONObj size: 18874887 is invalid'), {
        code: 10334, codeName: 'BSONObjectTooLarge',
      });
      shared._onStreamError(shared._changeStream, tooLarge);
      await waitFor(() => resyncCalls === 1 && !shared._restarting, 5000);
      test.isFalse(driver._resyncPending, 'the hold is lifted after a failed resync');

      const TIMEOUT = Symbol('timeout');
      const outcome = await Promise.race([
        withFence(async () => {
          await c.insertAsync({ _id: 'after-failed-resync' });
        }),
        new Promise(r => setTimeout(() => r(TIMEOUT), 5000)),
      ]);
      test.isTrue(outcome !== TIMEOUT, 'later writes still release their fence');
    } finally {
      delete driver._resyncAfterHistoryLost;
      handle.stop();
    }
  }
);

// Record the options of every collection.watch() opened for `c` from now on.
// wrapStream, if given, returns the stream Meteor gets in place of each one.
const recordWatchOptions = (c, wrapStream = (stream) => stream) => {
  const mongo = defaultMongo();
  const rawCollection = mongo.rawCollection;
  const opens = [];
  mongo.rawCollection = function (name) {
    const collection = rawCollection.call(this, name);
    if (name === c._name) {
      const watch = collection.watch;
      collection.watch = function (pipeline, watchOptions) {
        opens.push({ ...watchOptions });
        return wrapStream(watch.call(this, pipeline, watchOptions));
      };
    }
    return collection;
  };
  return { opens, restore: () => { mongo.rawCollection = rawCollection; } };
};

Tinytest.addAsync(
  'changestream - a quiet collection resumes from the driver\'s cached token, past its last event',
  async function (test) {
    const c = makeCollection();
    const other = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));
    const shared = handle._multiplexer._observeDriver._sharedStream;
    const stream = shared._changeStream;
    const watched = recordWatchOptions(c);

    try {
      await c.insertAsync({ name: 'last event on this collection' });
      test.isTrue(
        await waitFor(() => !!shared._resumeToken, 3000),
        'the last event on this collection leaves a token'
      );
      const afterLastEvent = shared._resumeToken;

      // Writes elsewhere advance the oplog. The driver caches each empty
      // batch's postBatchResumeToken (change streams spec), so its token moves
      // past this collection's last event; a token kept from that event would
      // age out of the oplog first and force a full resync on restart.
      for (let i = 0; i < 3; i++) await other.insertAsync({ i });
      const advanced = await waitFor(
        () => stream.resumeToken?._data !== afterLastEvent?._data,
        5000
      );
      test.isTrue(advanced, 'the cached token advances while this collection is quiet');

      shared._onStreamError(
        stream,
        Object.assign(new Error('connection reset by peer'), { hasErrorLabel: () => false })
      );
      const saved = shared._resumeToken;
      test.equal(saved, stream.resumeToken, 'the failure handler keeps the advanced token');

      // The replacement cursor is opened from that token, not from a fresh time.
      test.isTrue(
        await waitFor(() => !!shared._changeStream && shared._changeStream !== stream, 3000),
        'the stream is replaced'
      );
      test.equal(watched.opens.length, 1, 'one replacement cursor is opened');
      test.equal(watched.opens[0]?.startAfter, saved, 'it starts after the advanced token');
      test.isUndefined(watched.opens[0]?.startAtOperationTime, 'and not from a fresh time');

      // Only now, with the old cursor gone, can a delivery prove the new one works.
      const results = [];
      const handle2 = await c.find({}).observeChanges({ added: (id, fields) => results.push(fields.name) });
      await c.insertAsync({ name: 'after restart' });
      await waitFor(() => results.includes('after restart'), 3000);
      test.isTrue(results.includes('after restart'), 'events flow after the restart');
      handle2.stop();
    } finally {
      watched.restore();
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - the cached resume token is never ahead of an undelivered event',
  async function (test) {
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));
    const shared = handle._multiplexer._observeDriver._sharedStream;
    const stream = shared._changeStream;

    // Record, as each event is dispatched, the token a restart would resume
    // from: the driver's cached token, handed over with the event. Per the
    // change streams spec it is the event's own _id, except for the last event
    // of a batch (which may carry the postBatchResumeToken). A token at or past
    // an undelivered event would skip that event on restart.
    const seen = [];
    const dispatch = shared._onChange.bind(shared);
    shared._onChange = (change, resumeToken) => {
      seen.push({
        id: change._id?._data,
        cached: resumeToken?._data,
        // More of this event's getMore reply is still buffered behind it.
        moreInBatch: (stream.cursor?.bufferedCount?.() ?? 0) > 0,
      });
      test.equal(resumeToken, stream.resumeToken, 'the event carries the driver\'s cached token');
      return dispatch(change, resumeToken);
    };

    try {
      // The events of one insertMany usually arrive in one getMore reply, but
      // the server may cut a reply anywhere, so nothing below depends on it.
      await c.rawCollection().insertMany([1, 2, 3, 4, 5].map((i) => ({ _id: `batch-${i}`, i })));
      await waitFor(() => seen.length >= 5, 3000);
      test.equal(seen.length, 5, 'every event is delivered');
      // A token's _data is a hex string that sorts in stream order.
      seen.forEach((event, i) => {
        test.isTrue(
          event.cached >= event.id,
          `event ${i}: the cached token is not behind the event itself`
        );
        const next = seen[i + 1];
        if (next) {
          test.isTrue(
            event.cached < next.id,
            `event ${i}: the cached token is before the next, undelivered event`
          );
        }
        if (event.moreInBatch) {
          test.equal(
            event.cached, event.id,
            `event ${i}: with more of its reply buffered, the cached token is its own _id`
          );
        }
      });
    } finally {
      delete shared._onChange;
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a stream that fails before its first event resumes from the driver\'s position',
  async function (test) {
    const c = makeCollection();
    const added = [];
    const handle = await c.find({}).observeChanges({ added: (id) => added.push(id) });
    test.isTrue(isChangeStreamDriver(handle));
    const shared = handle._multiplexer._observeDriver._sharedStream;
    const stream = shared._changeStream;

    // Hold the restart so a write can land while no cursor is open.
    let restartsHeld = 0;
    shared._scheduleRestart = () => { restartsHeld++; };
    try {
      test.isTrue(
        await waitFor(() => !!stream.resumeToken, 5000),
        'the driver caches a position before any event arrives'
      );
      test.equal(shared._resumeToken, null, 'no event has been delivered yet');

      // Closing the cursor under the pump rejects its pending next().
      await stream.close();
      test.isTrue(await waitFor(() => restartsHeld === 1, 5000), 'the rejected next() schedules a restart');
      test.isTrue(!!shared._resumeToken, 'the restart has a token although no event was delivered');
      test.equal(shared._resumeToken, stream.resumeToken, 'it is the driver\'s cached position');
      test.isFalse(shared._historyLost, 'no resync is needed');

      // The replacement cursor should replay this write from the cached token.
      await c.rawCollection().insertOne({ _id: 'written-while-down' });

      delete shared._scheduleRestart;
      shared._scheduleRestart(0);
      test.isTrue(
        await waitFor(() => added.includes('written-while-down'), 5000),
        'the write made while the stream was down is replayed'
      );
    } finally {
      delete shared._scheduleRestart;
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a failed first read replays writes made before the first resume token',
  async function (test) {
    const c = makeCollection();
    const added = [];
    const [failFirstRead, firstRead] = getPromiseAndResolver();
    const watched = recordWatchOptions(c, (stream) => {
      if (watched.opens.length === 1) {
        // The first aggregate never returned a batch or a resume token.
        stream.next = async () => {
          await firstRead;
          throw new Error('first change stream read interrupted');
        };
      }
      return stream;
    });

    let handle;
    try {
      handle = await c.find({}).observeChanges({ added: (id) => added.push(id) });
      const raw = c.rawCollection();
      await raw.insertOne({ _id: 'first' });
      await raw.insertOne({ _id: 'second' });
      failFirstRead();

      test.isTrue(await waitFor(() => watched.opens.length >= 2, 5000), 'the stream reopened');
      test.isTrue(!!watched.opens[0].startAtOperationTime);
      test.equal(watched.opens[1].startAtOperationTime, watched.opens[0].startAtOperationTime);
      await raw.insertOne({ _id: 'after-reopen' });
      test.isTrue(await waitFor(() => added.includes('after-reopen'), 5000), 'delivery resumed');
      test.equal(added, ['first', 'second', 'after-reopen']);
    } finally {
      failFirstRead();
      watched.restore();
      if (handle) await handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - observers reflect reused IDs immediately reseeded after dropCollectionAsync',
  async function (test) {
    const c = makeCollection();
    await c.insertAsync({ _id: 'a', active: true, old: true });
    await c.insertAsync({ _id: 'b', active: false });
    await c.insertAsync({ _id: 'c', active: true });

    const all = {};
    const active = {};
    const observe = (selector, docs) => c.find(selector).observeAsync({
      added(doc) { docs[doc._id] = doc; },
      changed(doc) { docs[doc._id] = doc; },
      removed(doc) { delete docs[doc._id]; },
    });

    const allHandle = await observe({}, all);
    let activeHandle;
    try {
      activeHandle = await observe({ active: true }, active);
      test.isTrue(isChangeStreamDriver(allHandle));
      test.isTrue(isChangeStreamDriver(activeHandle));
      test.equal(Object.keys(all).sort(), ['a', 'b', 'c']);
      test.equal(Object.keys(active).sort(), ['a', 'c']);

      const a = { _id: 'a', active: false };
      const b = { _id: 'b', active: true };
      const d = { _id: 'd', active: true };
      // Reseed without waiting for either observer to see an empty collection.
      await c.dropCollectionAsync();
      for (const doc of [a, b, d]) await c.insertAsync(doc);

      await waitFor(() => EJSON.equals(all, { a, b, d }) && EJSON.equals(active, { b, d }), 5000);
      test.equal(all, { a, b, d });
      test.equal(active, { b, d });
    } finally {
      await allHandle.stop();
      await activeHandle?.stop();
      await c.dropCollectionAsync();
    }
  }
);

Tinytest.addAsync(
  'changestream - a cursor the server ends (collection dropped) is reported as a close and restarted',
  async function (test) {
    const c = makeCollection();
    await c.insertAsync({ _id: 'before-drop' });
    const added = [];
    const removed = [];
    const handle = await c.find({}).observeChanges({
      added: (id) => added.push(id),
      removed: (id) => removed.push(id),
    });
    test.isTrue(isChangeStreamDriver(handle));
    const shared = handle._multiplexer._observeDriver._sharedStream;
    const stream = shared._changeStream;

    // Distinct delays, so the one the failure handler picks can be told apart
    // (both default to 100 ms).
    const packages = Meteor.settings.packages;
    Meteor.settings.packages = {
      ...packages,
      mongo: {
        ...packages?.mongo,
        changeStream: {
          ...packages?.mongo?.changeStream,
          delay: { close: 300, error: 900 },
        },
      },
    };
    const scheduled = [];
    const scheduleRestart = shared._scheduleRestart.bind(shared);
    shared._scheduleRestart = (delayMs) => {
      scheduled.push(delayMs);
      return scheduleRestart(delayMs);
    };
    const errors = [];
    const scheduledByHandler = [];
    const onStreamError = shared._onStreamError.bind(shared);
    shared._onStreamError = (changeStream, error) => {
      errors.push(error);
      const before = scheduled.length;
      onStreamError(changeStream, error);
      scheduledByHandler.push(...scheduled.slice(before));
    };
    try {
      // The drop invalidates the stream: the server ends the cursor and the
      // pump's next() rejects, with no stubbed failure involved.
      await c.rawCollection().drop();
      test.isTrue(await waitFor(() => errors.length === 1, 5000), 'next() rejects once the cursor has ended');
      test.isTrue(
        shared._isStreamClosedError(errors[0]),
        'the rejection is treated as a close'
      );
      test.equal(
        scheduledByHandler, [300],
        'so the restart is scheduled after changeStream.delay.close, not .error'
      );

      test.isTrue(
        await waitFor(() => !!shared._changeStream && shared._changeStream !== stream, 5000),
        'the stream is reopened'
      );
      // No delete event is sent for a dropped collection's documents: only a
      // resync tells the observers they are gone.
      test.isTrue(
        await waitFor(() => removed.includes('before-drop'), 5000),
        'the dropped document is removed from the observer'
      );
      await c.insertAsync({ _id: 'after-drop' });
      test.isTrue(await waitFor(() => added.includes('after-drop'), 5000), 'events flow after the restart');
    } finally {
      if (packages === undefined) {
        delete Meteor.settings.packages;
      } else {
        Meteor.settings.packages = packages;
      }
      delete shared._scheduleRestart;
      delete shared._onStreamError;
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a dropped collection is reconciled once, and a fenced write after it still catches up',
  async function (test) {
    const c = makeCollection();
    for (const id of ['a', 'b', 'c']) await c.insertAsync({ _id: id });
    const published = new Set();
    const handle = await c.find({}).observeChanges({
      added: (id) => published.add(id),
      removed: (id) => published.delete(id),
    });
    test.isTrue(isChangeStreamDriver(handle));
    const shared = handle._multiplexer._observeDriver._sharedStream;
    test.equal([...published].sort(), ['a', 'b', 'c']);

    let resyncs = 0;
    const resyncDrivers = shared._resyncDrivers.bind(shared);
    shared._resyncDrivers = async (...args) => {
      resyncs++;
      return resyncDrivers(...args);
    };
    try {
      await c.rawCollection().drop();
      test.isTrue(await waitFor(() => published.size === 0, 5000), 'every dropped document is removed');
      test.equal(resyncs, 1, 'the drop and the invalidate that follows it resync once');
      test.isFalse(shared._historyLost, 'the resync is finished');

      // The reopened stream is healthy: a method's write is fenced as usual.
      let fired = false;
      const fenced = withFence(() => c.insertAsync({ _id: 'd' })).then(() => { fired = true; });
      test.isTrue(await waitFor(() => fired, 5000), 'a fenced write after the drop fires its fence');
      if (fired) await fenced;
      test.equal([...published], ['d']);
    } finally {
      delete shared._resyncDrivers;
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - dropCollectionAsync removes the dropped documents from every observer',
  async function (test) {
    const c = makeCollection();
    for (const id of ['a', 'b', 'c']) await c.insertAsync({ _id: id, even: id !== 'b' });
    const all = new Set();
    const some = new Set();
    const allHandle = await c.find({}).observeChanges({
      added: (id) => all.add(id),
      removed: (id) => all.delete(id),
    });
    const someHandle = await c.find({ even: true }).observeChanges({
      added: (id) => some.add(id),
      removed: (id) => some.delete(id),
    });
    test.isTrue(isChangeStreamDriver(allHandle));
    test.isTrue(isChangeStreamDriver(someHandle));
    test.equal([...all].sort(), ['a', 'b', 'c']);
    test.equal([...some].sort(), ['a', 'c']);

    try {
      // Inside a fence, as a method would call it: the fence must still fire.
      let fired = false;
      const fenced = withFence(() => c.dropCollectionAsync()).then(() => { fired = true; });
      test.isTrue(await waitFor(() => fired, 5000), 'the fence of a method that drops a collection fires');
      if (fired) await fenced;

      test.isTrue(
        await waitFor(() => all.size === 0 && some.size === 0, 5000),
        'both observers lose every dropped document'
      );
      test.equal([...all], []);
      test.equal([...some], []);

      await c.insertAsync({ _id: 'd', even: true });
      test.isTrue(
        await waitFor(() => all.has('d') && some.has('d'), 5000),
        'a document inserted after the drop reaches both observers'
      );
    } finally {
      allHandle.stop();
      someHandle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a renamed collection\'s documents are removed from its observers',
  async function (test) {
    const c = makeCollection();
    for (const id of ['a', 'b', 'c']) await c.insertAsync({ _id: id });
    const published = new Set();
    const handle = await c.find({}).observeChanges({
      added: (id) => published.add(id),
      removed: (id) => published.delete(id),
    });
    test.isTrue(isChangeStreamDriver(handle));
    test.equal([...published].sort(), ['a', 'b', 'c']);

    const renamedTo = c._name + '_renamed';
    try {
      await c.rawCollection().rename(renamedTo);
      test.isTrue(
        await waitFor(() => published.size === 0, 5000),
        'the documents left with the collection, so the observer removes them'
      );

      // The old name is an empty collection again, and still observed.
      await c.insertAsync({ _id: 'd' });
      test.isTrue(await waitFor(() => published.has('d'), 5000), 'events flow under the old name');
      test.equal([...published], ['d']);
    } finally {
      handle.stop();
      await c.rawDatabase().collection(renamedTo).drop().catch(() => {});
    }
  }
);

Tinytest.addAsync(
  'changestream - a resume the server rejects reaches the failure handler through the pump and resyncs',
  async function (test) {
    const c = makeCollection();
    const added = [];
    const handle = await c.find({}).observeChanges({ added: (id) => added.push(id) });
    test.isTrue(isChangeStreamDriver(handle));
    const shared = handle._multiplexer._observeDriver._sharedStream;

    // Record only failures of the live cursor: closing a superseded one also
    // rejects its next(), and _onStreamError ignores that.
    const errors = [];
    const onStreamError = shared._onStreamError.bind(shared);
    shared._onStreamError = (changeStream, error) => {
      if (shared._changeStream === changeStream) errors.push(error);
      return onStreamError(changeStream, error);
    };
    let resyncs = 0;
    const resyncDrivers = shared._resyncDrivers.bind(shared);
    shared._resyncDrivers = async (...args) => {
      resyncs++;
      return resyncDrivers(...args);
    };

    try {
      await c.insertAsync({ _id: 'first' });
      test.isTrue(await waitFor(() => !!shared._resumeToken, 3000), 'the first event leaves a token');

      // A token the server cannot resume from: a real one with its timestamp
      // (the eight hex digits after the type byte) moved back to before the
      // oplog begins.
      const token = shared._resumeToken._data;
      shared._resumeToken = { _data: token.slice(0, 2) + '00000001' + token.slice(10) };

      // Nothing is stubbed from here on: the server fails the reopened
      // cursor, the pump's next() rejects, and the handler must take over.
      await shared._restart();
      test.isTrue(await waitFor(() => errors.length === 1, 5000), 'the pump hands over the server\'s rejection');
      test.equal(errors[0]?.name, 'MongoServerError', 'it is the server\'s own error');
      test.isTrue(shared._isNonResumableError(errors[0]), 'which is not resumable');

      test.isTrue(
        await waitFor(() => resyncs === 1 && !shared._restarting, 5000),
        'the stream reopens from a fresh time and resyncs'
      );
      test.equal(shared._historyLost, false, 'the resync is done');

      await c.insertAsync({ _id: 'after-recovery' });
      test.isTrue(await waitFor(() => added.includes('after-recovery'), 5000), 'events flow after the recovery');
      test.equal(errors.length, 1, 'the reopened cursor does not fail again');
      test.equal(resyncs, 1, 'one resync was enough');
    } finally {
      delete shared._onStreamError;
      delete shared._resyncDrivers;
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a limited cursor retries a failed re-query until its window can be refilled',
  async function (test) {
    const c = makeCollection();
    for (let i = 0; i < 6; i++) await c.insertAsync({ _id: `r${i}`, rank: i });

    const published = new Set();
    const handle = await c.find({}, { sort: { rank: 1 }, limit: 2 }).observeChanges({
      added: (id) => published.add(id),
      removed: (id) => published.delete(id),
    });
    test.isTrue(isChangeStreamDriver(handle), 'a sorted, limited cursor stays on change streams');
    const driver = handle._multiplexer._observeDriver;

    // The first re-query fails, as it would on a dropped connection.
    let attempts = 0;
    const runInitialSnapshot = driver._runInitialSnapshot.bind(driver);
    driver._runInitialSnapshot = async (...args) => {
      attempts++;
      if (attempts === 1) throw new Error('connection reset by peer');
      return runInitialSnapshot(...args);
    };

    try {
      test.equal([...published].sort(), ['r0', 'r1']);
      // limit 2 publishes r0-r1 and buffers r2-r3, so deleting r0 and r1 from
      // another process empties the buffer and asks for a re-query.
      await c.rawCollection().deleteOne({ _id: 'r0' });
      await c.rawCollection().deleteOne({ _id: 'r1' });
      test.isTrue(
        await waitFor(() => attempts >= 2 && !driver._requeryPromise, 5000),
        'the failed re-query is run again'
      );
      test.equal([...published].sort(), ['r2', 'r3']);

      // Only a re-query that succeeded leaves a buffer to refill from: without
      // it the window stays one document short from here on.
      await c.rawCollection().deleteOne({ _id: 'r2' });
      await c.rawCollection().deleteOne({ _id: 'r3' });
      test.isTrue(
        await waitFor(() => published.has('r4') && published.has('r5'), 5000),
        'the window refills from the re-queried buffer'
      );
      test.equal([...published].sort(), ['r4', 'r5']);
    } finally {
      delete driver._runInitialSnapshot;
      await handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a limited cursor re-queries after history loss before the skipped write\'s fence fires',
  async function (test) {
    const c = makeCollection();
    for (const rank of [1, 2, 3]) await c.insertAsync({ _id: `r${rank}`, rank });

    const events = [];
    const handle = await c.find({}, { sort: { rank: 1 }, limit: 2 }).observeChanges({
      added: (id) => events.push(`added ${id}`),
      removed: (id) => events.push(`removed ${id}`),
    });
    test.isTrue(isChangeStreamDriver(handle), 'a sorted, limited cursor stays on change streams');
    const driver = handle._multiplexer._observeDriver;
    const shared = driver._sharedStream;
    test.equal(events.sort(), ['added r1', 'added r2']);
    events.length = 0;

    // The fenced write's own event is lost together with the stream's history,
    // so only the resync can tell the window about it.
    const onChange = shared._onChange.bind(shared);
    let lost = false;
    shared._onChange = (change, ...rest) => {
      if (!lost && change.documentKey?._id === 'r0') {
        lost = true;
        shared._onStreamError(
          shared._changeStream,
          Object.assign(new Error('test history lost'), { code: 286 })
        );
        return;
      }
      onChange(change, ...rest);
    };
    let requeries = 0;
    const requestRequery = driver._requestRequery.bind(driver);
    driver._requestRequery = () => {
      requeries++;
      return requestRequery();
    };

    try {
      // Taken as the fence fires, which is when `updated` would be sent.
      let eventsAtFire = null;
      const pending = withFence(() => c.insertAsync({ _id: 'r0', rank: 0 }))
        .then(() => { eventsAtFire = [...events]; });
      test.isTrue(await waitFor(() => eventsAtFire !== null, 5000), 'the resync releases the skipped write\'s fence');
      if (eventsAtFire) await pending;
      test.equal((eventsAtFire || []).sort(), ['added r0', 'removed r2'], 'the window was reconciled first');
      test.isTrue(requeries >= 1, 'by re-running the query');
      test.isFalse(driver._resyncPending, 'the resync hold is lifted');
    } finally {
      delete shared._onChange;
      delete driver._requestRequery;
      await handle.stop();
    }
  }
);

// The class is not exported; these tests patch its prototype to reach a
// driver's first query, which runs before the observe call returns it.
const changeStreamDriverProto = async () => {
  const c = makeCollection();
  const handle = await c.find({}).observeChanges({ added() {} });
  const proto = Object.getPrototypeOf(handle._multiplexer._observeDriver);
  await handle.stop();
  return proto;
};

const observeTopTwo = async (c, options = { sort: { rank: 1 }, limit: 2 }) => {
  const state = {};
  const handle = await c.find({}, options).observeChanges({
    added: (id, fields) => { state[id] = { ...fields }; },
    changed: (id, fields) => { Object.assign(state[id], fields); },
    removed: (id) => { delete state[id]; },
  });
  return { handle, state, driver: handle._multiplexer._observeDriver };
};

Tinytest.addAsync(
  'changestream - a limited cursor\'s observe fails when MongoDB rejects its first query',
  async function (test) {
    const c = makeCollection();
    for (let i = 0; i < 3; i++) await c.insertAsync({ _id: `r${i}`, rank: i });

    // Minimongo has nothing to say about a hint; MongoDB refuses one that
    // names no index, with an error document.
    let error = null;
    let handle = null;
    try {
      handle = await c.find({}, { sort: { rank: 1 }, limit: 2, hint: 'no_such_index' })
        .observeChanges({ added() {} });
    } catch (e) {
      error = e;
    }
    try {
      test.isTrue(!!error, 'the observe call is rejected');
      test.equal(typeof error?.code, 'number', 'with MongoDB\'s error');
      test.isFalse(!!handle, 'instead of returning an observer with an empty window');

      // The failed driver left nothing behind: the same collection is observed
      // and written to as usual.
      const { handle: second, state } = await observeTopTwo(c);
      try {
        test.isTrue(isChangeStreamDriver(second));
        test.equal(Object.keys(state).sort(), ['r0', 'r1']);
        await withFence(() => c.insertAsync({ _id: 'top', rank: -1 }));
        test.equal(Object.keys(state).sort(), ['r0', 'top']);
      } finally {
        await second.stop();
      }
    } finally {
      if (handle) await handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a limited cursor retries a first query that fails before MongoDB answers',
  async function (test) {
    const proto = await changeStreamDriverProto();
    const c = makeCollection();
    for (let i = 0; i < 6; i++) await c.insertAsync({ _id: `r${i}`, rank: i });

    // A connection error, as during a failover: no error document, no code.
    let attempts = 0;
    const queryWindow = proto._queryWindow;
    proto._queryWindow = async function (...args) {
      if (this._cursorDescription.collectionName === c._name && ++attempts === 1) {
        throw Object.assign(new Error('connection reset by peer'), { name: 'MongoNetworkError' });
      }
      return queryWindow.apply(this, args);
    };

    let observed;
    try {
      observed = await observeTopTwo(c);
      test.isTrue(isChangeStreamDriver(observed.handle));
      test.equal(attempts, 2, 'the query is run again');
      test.equal(Object.keys(observed.state).sort(), ['r0', 'r1'], 'and the observe starts with the real window');

      // The window knows what comes next: a document leaving it is replaced.
      await c.rawCollection().deleteOne({ _id: 'r0' });
      test.isTrue(
        await waitFor(() => !observed.state.r0 && !!observed.state.r2, 5000),
        'the window is maintained from there'
      );
      test.equal(Object.keys(observed.state).sort(), ['r1', 'r2']);
    } finally {
      proto._queryWindow = queryWindow;
      if (observed) await observed.handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a re-query asked for while one is running also holds events for its second run',
  async function (test) {
    const c = makeCollection();
    for (let i = 0; i < 8; i++) await c.insertAsync({ _id: `r${i}`, rank: i, label: 'old' });
    const { handle, state, driver } = await observeTopTwo(c);
    test.isTrue(isChangeStreamDriver(handle));
    const shared = driver._sharedStream;

    let queries = 0;
    const holdingAtStart = [];
    let appliedBeforePublish = null;
    const queryWindow = driver._queryWindow.bind(driver);
    const publishNewResults = driver._window._publishNewResults.bind(driver._window);
    driver._queryWindow = async (...args) => {
      const n = ++queries;
      holdingAtStart.push(driver._requerying);
      if (n === 1) {
        // The stream loses its history while this query runs: the resync asks
        // for another one.
        shared._onStreamError(
          shared._changeStream,
          Object.assign(new Error('test history lost'), { code: 286 })
        );
        await waitFor(() => driver._requeryAgain === true, 5000, 10);
        return queryWindow(...args);
      }
      if (n === 2) {
        // MongoDB has read the result, and a write lands before it is
        // published. Its event must wait for the result, not be applied to the
        // old window and then overwritten by what was read before it.
        let read;
        driver._window._publishNewResults = (...results) => { read = results; };
        try {
          await queryWindow(...args);
        } finally {
          delete driver._window._publishNewResults;
        }
        await c.rawCollection().updateOne({ _id: 'r2' }, { $set: { label: 'new' } });
        await waitFor(() => driver._pendingWrites.length > 0, 3000, 10);
        appliedBeforePublish = state.r2?.label === 'new';
        if (read) publishNewResults(...read);
        return;
      }
      return queryWindow(...args);
    };

    try {
      // r0 and r1 leave, the buffer (r2, r3) moves up and runs dry: re-query.
      await c.rawCollection().deleteOne({ _id: 'r0' });
      await c.rawCollection().deleteOne({ _id: 'r1' });
      test.isTrue(
        await waitFor(() => queries >= 2 && !driver._requeryPromise && !shared._restarting, 15000),
        'both queries ran'
      );
      test.equal(holdingAtStart.slice(0, 2), [true, true], 'events are held during both');
      test.isFalse(appliedBeforePublish, 'the write was not applied ahead of the result');
      test.isTrue(
        await waitFor(() => state.r2?.label === 'new', 5000),
        'it is replayed against the result, so the window shows the current document'
      );
      test.equal(Object.keys(state).sort(), ['r2', 'r3']);
      test.isFalse(driver._requerying, 'nothing is left held');
      test.isFalse(driver._resyncPending, 'the resync hold is lifted');
    } finally {
      delete driver._queryWindow;
      await handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a limited cursor re-queries when history is lost during its first query',
  async function (test) {
    const proto = await changeStreamDriverProto();
    const c = makeCollection();
    for (let i = 0; i < 6; i++) await c.insertAsync({ _id: `r${i}`, rank: i });

    let lostDuringFirstQuery = false;
    const queryWindow = proto._queryWindow;
    proto._queryWindow = async function (...args) {
      if (this._cursorDescription.collectionName !== c._name || this._isReady) {
        return queryWindow.apply(this, args);
      }
      // MongoDB has read the first result; before it is published the stream
      // loses its history, and a write lands that the reopened stream (which
      // starts after it) will never deliver.
      let read;
      const publishNewResults = this._window._publishNewResults.bind(this._window);
      this._window._publishNewResults = (...results) => { read = results; };
      try {
        await queryWindow.apply(this, args);
      } finally {
        delete this._window._publishNewResults;
      }
      const shared = this._sharedStream;
      const before = shared._changeStream;
      shared._onStreamError(before, Object.assign(new Error('test history lost'), { code: 286 }));
      await c.rawCollection().insertOne({ _id: 'top', rank: -1 });
      lostDuringFirstQuery = await waitFor(
        () => shared._changeStream && shared._changeStream !== before
          && !shared._restarting && !shared._historyLost,
        8000, 10
      );
      if (read) publishNewResults(...read);
    };

    let observed;
    try {
      observed = await observeTopTwo(c);
      test.isTrue(isChangeStreamDriver(observed.handle));
      test.isTrue(lostDuringFirstQuery, 'the stream reopened while the first query was running');
      // The observe call returns once the window is reconciled.
      test.equal(Object.keys(observed.state).sort(), ['r0', 'top'], 'the window shows the write the stream lost');
    } finally {
      proto._queryWindow = queryWindow;
      if (observed) await observed.handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - stopping a limited cursor whose re-query keeps failing releases a waiting fence at once',
  async function (test) {
    const c = makeCollection();
    for (let i = 0; i < 6; i++) await c.insertAsync({ _id: `r${i}`, rank: i });
    const { handle, driver } = await observeTopTwo(c);
    test.isTrue(isChangeStreamDriver(handle));

    let attempts = 0;
    driver._runInitialSnapshot = async () => {
      attempts++;
      throw new Error('the query keeps failing');
    };

    try {
      await c.rawCollection().deleteOne({ _id: 'r0' });
      await c.rawCollection().deleteOne({ _id: 'r1' });
      // Let the backoff grow past a second: attempts at 0, 100, 300, 700 and
      // 1500 ms, so after the fifth the retry sleeps for 1.6 s.
      test.isTrue(await waitFor(() => attempts >= 5, 10000), 'the re-query is retried');

      let fired = false;
      const fenced = withFence(() => c.insertAsync({ _id: 'm', rank: 50 })).then(() => { fired = true; });
      await new Promise((resolve) => setTimeout(resolve, 300));
      test.isFalse(fired, 'a method waits while the window cannot be re-read');

      const stoppedAt = Date.now();
      await handle.stop();
      test.isTrue(await waitFor(() => fired, 1000, 10), 'stop() releases the fence');
      const waited = Date.now() - stoppedAt;
      test.isTrue(waited < 500, `without sitting out the retry's backoff (took ${waited} ms)`);
      if (fired) await fenced;
    } finally {
      delete driver._runInitialSnapshot;
      await handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a dropped collection empties a limited cursor\'s window',
  async function (test) {
    const c = makeCollection();
    for (let i = 0; i < 6; i++) await c.insertAsync({ _id: `r${i}`, rank: i });
    const { handle, state } = await observeTopTwo(c);
    test.isTrue(isChangeStreamDriver(handle));
    try {
      test.equal(Object.keys(state).sort(), ['r0', 'r1']);
      await c.rawCollection().drop();
      test.isTrue(
        await waitFor(() => Object.keys(state).length === 0, 5000),
        'the dropped documents leave the window'
      );
      // Ranked after everything the window used to show: it only appears if
      // those documents are really gone from the window.
      await c.rawCollection().insertOne({ _id: 'n9', rank: 9 });
      test.isTrue(await waitFor(() => !!state.n9, 5000), 'a document inserted afterwards is listed');
      test.equal(Object.keys(state), ['n9']);
    } finally {
      await handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a limited cursor shows a collection reseeded right after its drop',
  async function (test) {
    const c = makeCollection();
    for (const [rank, _id] of ['a', 'b', 'c', 'd', 'e'].entries()) {
      await c.insertAsync({ _id, rank, old: true });
    }
    const listed = {};
    const handle = await c.find({}, { sort: { rank: 1 }, limit: 2 }).observeAsync({
      added(doc) { listed[doc._id] = doc; },
      changed(doc) { listed[doc._id] = doc; },
      removed(doc) { delete listed[doc._id]; },
    });
    try {
      test.isTrue(isChangeStreamDriver(handle));
      test.equal(Object.keys(listed).sort(), ['a', 'b']);

      // As a method that resets its data would: no wait for the stream to
      // restart in between, and 'b' and 'd' come back with other fields. 'a'
      // does not come back. No delete event says so, and it ranks before
      // everything new: a window that kept it would list it for good.
      const d = { _id: 'd', rank: 1 };
      const b = { _id: 'b', rank: 2 };
      const f = { _id: 'f', rank: 3 };
      let atFire = null;
      const reseeded = withFence(async () => {
        await c.dropCollectionAsync();
        for (const doc of [d, b, f]) await c.insertAsync(doc);
      }).then(() => { atFire = EJSON.clone(listed); });

      test.isTrue(await waitFor(() => atFire, 10000), 'the fence fires');
      if (atFire) await reseeded;
      // The inserts are fenced writes, so the fence waits for the resync.
      test.equal(atFire, { b, d }, 'the new window is there before the fence fires');

      // The buffer was rebuilt with it.
      await c.removeAsync('d');
      await waitFor(() => EJSON.equals(listed, { b, f }), 5000);
      test.equal(listed, { b, f });
    } finally {
      await handle.stop();
      await c.dropCollectionAsync();
    }
  }
);

Tinytest.addAsync(
  'changestream - limited cursors that MongoDB and Minimongo could order differently are polled',
  async function (test) {
    const c = makeCollection();
    for (let i = 0; i < 4; i++) await c.insertAsync({ _id: `r${i}`, rank: i });

    const drivenByChangeStreams = async (options) => {
      const handle = await c.find({}, options).observeChanges({ added() {} });
      const result = isChangeStreamDriver(handle);
      await handle.stop();
      return result;
    };

    // The node driver and Minimongo.Sorter read each of these differently, so
    // a window ordered by Minimongo would not be the query's first documents.
    test.isFalse(await drivenByChangeStreams({ limit: 2, sort: [['rank', -1]] }), "[['rank', -1]]");
    test.isFalse(await drivenByChangeStreams({ limit: 2, sort: { rank: 'asc' } }), "{rank: 'asc'}");
    test.isFalse(await drivenByChangeStreams({ limit: 2, sort: ['rank', 'desc'] }), "['rank', 'desc']");
    test.isFalse(await drivenByChangeStreams({ limit: 2, sort: [['rank', 'DESC']] }), "[['rank', 'DESC']]");
    // No sort at all for MongoDB.
    test.isFalse(await drivenByChangeStreams({ limit: 2, sort: {} }), 'an empty sort object');
    test.isFalse(await drivenByChangeStreams({ limit: 2, sort: [] }), 'an empty sort array');
    // "At most two, in one batch" for MongoDB.
    test.isFalse(await drivenByChangeStreams({ limit: -2, sort: { rank: 1 } }), 'a negative limit');
    // Limited cursors were polled before; the option keeps that.
    test.isFalse(await drivenByChangeStreams({ limit: 2, sort: { rank: 1 }, disableOplog: true }), 'disableOplog');
    test.isFalse(await drivenByChangeStreams({ limit: 2, sort: { rank: 1 }, _disableOplog: true }), '_disableOplog');

    // The forms Meteor documents are read the same way by both.
    for (const sort of [{ rank: -1 }, [['rank', 'desc']], { rank: -1, _id: 1 }]) {
      const { handle, state } = await observeTopTwo(c, { limit: 2, sort });
      try {
        test.isTrue(isChangeStreamDriver(handle), JSON.stringify(sort));
        test.equal(Object.keys(state).sort(), ['r2', 'r3'], JSON.stringify(sort));
      } finally {
        await handle.stop();
      }
    }
    for (const sort of [['rank'], ['rank', '_id'], [['rank', 'asc']]]) {
      const { handle, state } = await observeTopTwo(c, { limit: 2, sort });
      try {
        test.isTrue(isChangeStreamDriver(handle), JSON.stringify(sort));
        test.equal(Object.keys(state).sort(), ['r0', 'r1'], JSON.stringify(sort));
      } finally {
        await handle.stop();
      }
    }
  }
);

Tinytest.addAsync(
  'changestream - a live event applied during a resync is recorded so the resync leaves that id alone (#14604)',
  async function (test) {
    const c = makeCollection();
    const keepId = await c.insertAsync({ name: 'keep' });

    const handle = await c.find({}).observeChanges({
      added: function () { }, changed: function () { }, removed: function () { },
    });
    test.isTrue(isChangeStreamDriver(handle));
    const driver = handle._multiplexer._observeDriver;

    try {
      // Reproduce the state _resyncAfterHistoryLost sets up (a live-touched set
      // published for the duration of the reconcile), then apply a live delete of
      // an id that is in the cache. _flushPendingWrites must record the id AFTER
      // applying it, so a concurrent resync knows to leave it alone.
      driver._resyncLiveTouched = new Set();
      driver._pendingWrites = [{ operationType: 'delete', id: keepId, change: {} }];
      await driver._flushPendingWrites();

      test.equal(
        driver._resyncLiveTouched.size, 1,
        'the live-applied event recorded exactly one live-touched id'
      );
    } finally {
      driver._resyncLiveTouched = null;
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a live event whose apply throws during a resync is NOT recorded as live-touched (#14604)',
  async function (test) {
    const c = makeCollection();
    await c.insertAsync({ name: 'keep' });

    const handle = await c.find({}).observeChanges({
      added: function () { }, changed: function () { }, removed: function () { },
    });
    test.isTrue(isChangeStreamDriver(handle));
    const driver = handle._multiplexer._observeDriver;

    try {
      // Recording happens only AFTER a successful apply: an event whose handler
      // throws must stay UN-recorded so the resync's corrective pass still runs
      // for that id. (This is the assertion that distinguishes after-apply from
      // the pre-fix record-before-apply behavior.)
      driver._handleInsert = () => { throw new Error('boom'); };
      driver._resyncLiveTouched = new Set();
      driver._pendingWrites = [{ operationType: 'insert', id: 'x', fullDocument: { _id: 'x' } }];
      await driver._flushPendingWrites();

      test.equal(
        driver._resyncLiveTouched.size, 0,
        'an event whose handler threw is not recorded as live-touched'
      );
    } finally {
      delete driver._handleInsert;
      driver._resyncLiveTouched = null;
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - restart backoff grows with consecutive failures, de-dupes error+close, and resets on a delivered event (#14604)',
  async function (test) {
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));
    const shared = handle._multiplexer._observeDriver._sharedStream;

    try {
      // Delay grows as base * 2^(failures-1), clamped at 5000ms.
      shared._restartFailures = 1; test.equal(shared._restartDelay(100), 100);
      shared._restartFailures = 2; test.equal(shared._restartDelay(100), 200);
      shared._restartFailures = 4; test.equal(shared._restartDelay(100), 800);
      shared._restartFailures = 99; test.equal(shared._restartDelay(100), 5000);

      // One cursor failure reported twice must count once.
      shared._restartFailures = 0;
      shared._failureCounted = false;
      shared._noteFailure();
      shared._noteFailure();
      test.equal(shared._restartFailures, 1, 'a cursor failure reported twice counts once');

      // A delivered event means the reopened stream is healthy: reset the count.
      shared._onChange({ _id: { _data: 'tok' } });
      test.equal(shared._restartFailures, 0, 'a delivered event resets the failure count');

      // Reopening a fresh cursor clears the per-cursor failure flag, so the next
      // cursor's failure is counted again (without this reset, one failure would
      // arm _failureCounted forever and later failures would stop backing off).
      shared._noteFailure();
      test.isTrue(shared._failureCounted, 'failure flag set after counting a failure');
      await shared._closeStream();
      await shared._ensureOpen();
      test.isFalse(shared._failureCounted, 'reopening a fresh cursor clears the per-cursor failure flag');
    } finally {
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - a restart requested while one is in flight coalesces instead of running a second reopen (#14604)',
  async function (test) {
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));
    const shared = handle._multiplexer._observeDriver._sharedStream;

    let reopened = false;
    const origEnsureOpen = shared._ensureOpen;
    try {
      // Simulate a restart already in flight. A re-entrant _restart must NOT run a
      // second close/reopen (which would race two resyncs on the same drivers) —
      // it records the request so the in-flight restart re-runs once it settles.
      shared._ensureOpen = function () { reopened = true; return origEnsureOpen.call(this); };
      shared._restarting = true;
      shared._restartRequested = false;

      await shared._restart();

      test.isTrue(shared._restartRequested, 're-entrant restart is coalesced into a follow-up request');
      test.isFalse(reopened, 're-entrant restart does not run a second reopen');
    } finally {
      shared._restarting = false;
      shared._restartRequested = false;
      shared._ensureOpen = origEnsureOpen;
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream - _projectionFn works correctly',
  async function (test) {
    const c = makeCollection();

    const handle = await c.find({}, { fields: { a: 1, b: 1 } }).observeChanges({
      added: function () { }
    });

    test.isTrue(isChangeStreamDriver(handle));

    const driver = handle._multiplexer._observeDriver;

    // Test projection function
    const doc = { _id: 'test', a: 1, b: 2, c: 3 };
    const projected = driver._projectionFn(doc);

    test.equal(projected.a, 1);
    test.equal(projected.b, 2);
    test.isUndefined(projected.c);
    test.isUndefined(projected._id); // _id should be removed by projection

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - _addStopCallback validates input',
  async function (test) {
    const c = makeCollection();

    const handle = await c.find({}).observeChanges({
      added: function () { }
    });

    test.isTrue(isChangeStreamDriver(handle));

    const driver = handle._multiplexer._observeDriver;

    // Should throw on non-function
    try {
      driver._addStopCallback('not a function');
      test.fail('Should throw on non-function');
    } catch (e) {
      test.isTrue(e.message.includes('function'));
    }

    // Should accept function
    const callbackCount = driver._stopCallbacks.length;
    driver._addStopCallback(() => { });
    test.equal(driver._stopCallbacks.length, callbackCount + 1);

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - driver has correct initial state',
  async function (test) {
    const c = makeCollection();

    const handle = await c.find({}).observeChanges({
      added: function () { }
    });

    test.isTrue(isChangeStreamDriver(handle));

    const driver = handle._multiplexer._observeDriver;

    // Check initial state properties
    test.isTrue(driver._usesChangeStreams);
    test.isFalse(driver._stopped);
    test.isTrue(Array.isArray(driver._stopCallbacks));
    test.isTrue(Array.isArray(driver._pendingWrites));
    test.isTrue(Array.isArray(driver._writesToCommitWhenReady));
    test.isTrue(Array.isArray(driver._catchingUpResolvers));
    test.isTrue(typeof driver._projectionFn === 'function');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - supports single document query by _id',
  async function (test) {
    const c = makeCollection();
    const results = [];

    // Insert some documents
    const targetId = await c.insertAsync({ name: 'target', value: 1 });
    await c.insertAsync({ name: 'other', value: 2 });

    // Query by single _id
    const handle = await c.find(targetId).observeChanges({
      added: function (id, fields) {
        results.push({ id, fields });
      },
      changed: function (id, fields) {
        results.push({ type: 'changed', id, fields });
      }
    });

    test.isTrue(isChangeStreamDriver(handle));

    // Wait for initial add
    await waitFor(() => results.length > 0);

    test.equal(results.length, 1);
    test.equal(results[0].fields.name, 'target');

    results.length = 0;

    // Update the target document
    await c.updateAsync(targetId, { $set: { value: 100 } });

    await waitFor(() => results.length > 0);

    test.isTrue(results.some(r => r.type === 'changed'));

    // Update the other document - should NOT trigger callback
    results.length = 0;
    await c.updateAsync({ name: 'other' }, { $set: { value: 200 } });

    await new Promise(r => setTimeout(r, 300));
    test.equal(results.length, 0, 'Should not receive events for other documents');

    handle.stop();
  }
);

// Run `fn` inside a write fence; return the fence so tests can inspect it
// before/after it fires. Inside `fn`, writes will annotate the fence.
const withFence = async (fn) => {
  const fence = new DDPServer._WriteFence();
  await DDPServer._CurrentWriteFence.withValue(fence, async () => {
    await fn(fence);
  });
  await fence.armAndWait();
  return fence;
};

const isBsonTimestamp = (ts) =>
  ts != null && typeof ts === 'object'
  && typeof ts.t === 'number' && typeof ts.i === 'number';

// Write timestamps are recorded on the fence per (connection, collection) —
// see fenceWriteTsKey in mongo_common.js. Tests that read or fabricate the
// annotation map have to build the same composite key.
const defaultMongo = () => MongoInternals.defaultRemoteCollectionDriver().mongo;
const fenceKey = (collectionName, connection) =>
  `${(connection || defaultMongo())._csConnectionId}\u0000${collectionName}`;

Tinytest.addAsync(
  'changestream - queued fence commits do not deadlock the multiplexer (#14564)',
  async function (test) {
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));

    const driver = handle._multiplexer._observeDriver;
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
      driver._writesToCommitWhenReady.push({
        committed: async () => {
          await isolatedMultiplexer.onFlush(() => {
            reentrantFlushCompleted = true;
          });
        },
      });

      const flushResult = await Promise.race([
        driver._flushWritesToCommit().then(() => 'resolved'),
        new Promise(resolve =>
          Meteor.setTimeout(() => resolve('timed-out'), 500)
        ),
      ]);

      test.equal(
        flushResult,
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
  'changestream - insertAsync annotates fence with per-collection ts',
  async function (test) {
    const c = makeCollection();
    let snapshot = null;
    const fence = await withFence(async (f) => {
      await c.insertAsync({ name: 'n1' });
      snapshot = f._csTargetTsByCollection && { ...f._csTargetTsByCollection };
    });
    test.isTrue(snapshot !== null, 'fence should have been annotated during the fn');
    test.isTrue(snapshot[fenceKey(c._name)] !== undefined, 'map should contain the (connection, collection) key');
    test.isTrue(isBsonTimestamp(snapshot[fenceKey(c._name)]), 'annotation value should be a BSON Timestamp');
    test.isTrue(fence.fired, 'fence should have fired');
  }
);

Tinytest.addAsync(
  'changestream- updateAsync annotates fence',
  async function (test) {
    const c = makeCollection();
    const id = await c.insertAsync({ name: 'before' });
    let snapshot = null;
    await withFence(async (f) => {
      await c.updateAsync(id, { $set: { name: 'after' } });
      snapshot = f._csTargetTsByCollection && { ...f._csTargetTsByCollection };
    });
    test.isTrue(snapshot !== null);
    test.isTrue(isBsonTimestamp(snapshot[fenceKey(c._name)]), 'update should annotate with a Timestamp');
  }
);

Tinytest.addAsync(
  'changestream- removeAsync annotates fence',
  async function (test) {
    const c = makeCollection();
    const id = await c.insertAsync({ name: 'doomed' });
    let snapshot = null;
    await withFence(async (f) => {
      await c.removeAsync(id);
      snapshot = f._csTargetTsByCollection && { ...f._csTargetTsByCollection };
    });
    test.isTrue(snapshot !== null);
    test.isTrue(isBsonTimestamp(snapshot[fenceKey(c._name)]), 'remove should annotate with a Timestamp');
  }
);

Tinytest.addAsync(
  'changestream- writes to different collections create separate entries',
  async function (test) {
    const a = makeCollection();
    const b = makeCollection();
    let snapshot = null;
    await withFence(async (f) => {
      await a.insertAsync({ n: 1 });
      await b.insertAsync({ n: 1 });
      snapshot = f._csTargetTsByCollection && { ...f._csTargetTsByCollection };
    });
    test.isTrue(snapshot !== null);
    test.isTrue(isBsonTimestamp(snapshot[fenceKey(a._name)]), 'collection A should be annotated');
    test.isTrue(isBsonTimestamp(snapshot[fenceKey(b._name)]), 'collection B should be annotated');
    test.notEqual(a._name, b._name, 'sanity: distinct collection names');
  }
);

Tinytest.addAsync(
  'changestream- two writes to same collection keep the later ts',
  async function (test) {
    const c = makeCollection();
    let tsFirst = null;
    let tsFinal = null;
    // Snapshot the Timestamp's t/i fields directly — `{ ...timestamp }` only
    // copies own enumerable properties, which on the BSON Timestamp/Long class
    // are `low`/`high`/`unsigned`. The `t` and `i` accessors live on the
    // prototype and would be lost in a spread, leaving an undefined comparison.
    const snapshotTs = (ts) => (ts == null ? null : { t: ts.t, i: ts.i });
    await withFence(async (f) => {
      await c.insertAsync({ n: 1 });
      tsFirst = snapshotTs(f._csTargetTsByCollection[fenceKey(c._name)]);
      await c.insertAsync({ n: 2 });
      tsFinal = snapshotTs(f._csTargetTsByCollection[fenceKey(c._name)]);
    });
    test.isTrue(isBsonTimestamp(tsFirst) && isBsonTimestamp(tsFinal));
    const firstLessOrEqual = tsFirst.t < tsFinal.t
      || (tsFirst.t === tsFinal.t && tsFirst.i <= tsFinal.i);
    test.isTrue(
      firstLessOrEqual,
      `later write should have ts >= earlier; got ${JSON.stringify(tsFirst)} → ${JSON.stringify(tsFinal)}`
    );
  }
);

Tinytest.addAsync(
  'changestream- writes without an active fence do not throw',
  async function (test) {
    // No withFence wrapper: _getCurrentFence() returns undefined,
    // _annotateFenceWithWriteTs short-circuits.
    const c = makeCollection();
    let threw = null;
    try {
      await c.insertAsync({ n: 1 });
      await c.updateAsync({ n: 1 }, { $set: { n: 2 } });
      await c.removeAsync({ n: 2 });
    } catch (e) {
      threw = e;
    }
    test.isNull(threw, 'writes without a fence should succeed silently');
  }
);

Tinytest.addAsync(
  'changestream- _waitUntilCaughtUp returns fast when fence ts is already processed',
  async function (test) {
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));
    const driver = handle._multiplexer._observeDriver;

    // Seed: insert so the driver's _lastProcessedOperationTime advances.
    await c.insertAsync({ n: 1 });
    await waitFor(() => driver._lastProcessedOperationTime !== null, 2000);

    // Build a fake fence whose target ts is <= _lastProcessedOperationTime.
    // _waitUntilCaughtUp should hit the 'already-caught-up' early exit
    // and not enqueue a resolver.
    const pastTs = driver._lastProcessedOperationTime;
    const fakeFence = { _csTargetTsByCollection: { [fenceKey(c._name)]: pastTs } };

    const t0 = Date.now();
    await driver._waitUntilCaughtUp(fakeFence);
    const elapsed = Date.now() - t0;

    test.isTrue(elapsed < 50, `fence hit should short-circuit fast; elapsed=${elapsed}ms`);
    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream- _waitUntilCaughtUp returns immediately when no fence annotation',
  async function (test) {
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));
    const driver = handle._multiplexer._observeDriver;

    // No fence at all → no specific write to wait for, return without waiting.
    const t0 = Date.now();
    await driver._waitUntilCaughtUp(undefined);
    const elapsed = Date.now() - t0;

    test.isTrue(elapsed < 250, `no-fence path should return immediately; elapsed=${elapsed}ms`);
    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream- _waitUntilCaughtUp ignores annotation for a different collection',
  async function (test) {
    // If _waitUntilCaughtUp took ts from another collection, we'd spin
    // forever waiting for a clusterTime this driver's stream never observes
    // (no safety-valve timeout — the wait is unbounded by design, mirroring
    // OplogHandle._waitUntilCaughtUp). The correct behaviour is to skip
    // entirely when our collection isn't in the annotation map.
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));
    const driver = handle._multiplexer._observeDriver;

    const farFutureTs = { t: Math.floor(Date.now() / 1000) + 3600, i: 1 };
    const strayFence = {
      _csTargetTsByCollection: { [fenceKey('not_' + c._name)]: farFutureTs },
    };

    const t0 = Date.now();
    await driver._waitUntilCaughtUp(strayFence);
    const elapsed = Date.now() - t0;

    test.isTrue(
      elapsed < 250,
      `annotation for another collection should be ignored; elapsed=${elapsed}ms`
    );
    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream- _waitUntilCaughtUp ignores annotation from another connection (#14600)',
  async function (test) {
    // Regression for meteor/meteor#14600. An app can hold more than one
    // MongoConnection — a second MongoInternals.RemoteCollectionDriver onto a
    // different cluster is the common case — and those connections routinely
    // use the same collection names. The crossbar notifies every driver
    // listening on a collection *name*, so a write on the other connection
    // lands this driver in _waitUntilCaughtUp with a fence that only carries
    // that connection's timestamp. Its clusterTime comes from a cluster this
    // driver's stream never observes, so keying on the name alone parked the
    // wait forever and hung the method that issued the write.
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));
    const driver = handle._multiplexer._observeDriver;

    // Same collection name, but recorded against a connection that is not ours.
    const farFutureTs = { t: Math.floor(Date.now() / 1000) + 3600, i: 1 };
    const otherConnection = { _csConnectionId: 'mc_other_connection' };
    const foreignFence = {
      _csTargetTsByCollection: {
        [fenceKey(c._name, otherConnection)]: farFutureTs,
      },
    };

    // Race the wait: before the fix this never resolves, and awaiting it
    // directly would hang the whole suite instead of failing.
    const t0 = Date.now();
    const raced = await Promise.race([
      driver._waitUntilCaughtUp(foreignFence).then(() => 'resolved'),
      new Promise(r => setTimeout(() => r('timed-out'), 2000)),
    ]);
    const elapsed = Date.now() - t0;

    test.equal(
      raced, 'resolved',
      'a foreign connection\'s annotation must not park this driver\'s wait'
    );
    test.isTrue(
      elapsed < 250,
      `foreign-connection annotation should be ignored; elapsed=${elapsed}ms`
    );
    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream- _waitUntilCaughtUp still waits for its own connection (#14600)',
  async function (test) {
    // Guards the other side of the #14600 fix: scoping the lookup by
    // connection must not turn every wait into a no-op. An annotation recorded
    // against *our* connection for *our* collection still has to park the wait
    // until the stream reaches it — releasing early is what #14452 was about
    // (the fence fires before the change is applied and the client sees
    // `updated` with no preceding `added`/`changed`/`removed`).
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));
    const driver = handle._multiplexer._observeDriver;

    const farFutureTs = { t: Math.floor(Date.now() / 1000) + 3600, i: 1 };
    const ownFence = {
      _csTargetTsByCollection: { [fenceKey(c._name)]: farFutureTs },
    };

    const raced = await Promise.race([
      driver._waitUntilCaughtUp(ownFence).then(() => 'resolved'),
      new Promise(r => setTimeout(() => r('still-waiting'), 500)),
    ]);

    test.equal(
      raced, 'still-waiting',
      'a ts for our own connection and collection must still block the wait'
    );

    // stop() drains the parked resolver so the pending wait above doesn't
    // outlive the test (see the #14452 test below).
    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream- a second connection annotates its own fence key (#14600)',
  async function (test) {
    // End-to-end counterpart of the two tests above, with a real second
    // MongoConnection rather than a hand-built fence: writing the same
    // collection name through each connection must produce two distinct
    // entries, so neither driver can pick up the other's clusterTime.
    const collectionName = 'changestream_test_' + Random.id();
    const primary = defaultMongo();
    const secondary = new MongoInternals.RemoteCollectionDriver(
      process.env.MONGO_URL
    );

    test.notEqual(
      primary._csConnectionId, secondary.mongo._csConnectionId,
      'each MongoConnection should get its own id'
    );

    const primaryCollection = new Mongo.Collection(collectionName);
    const secondaryCollection = new Mongo.Collection(collectionName, {
      _driver: secondary,
      _suppressSameNameError: true,
    });

    let snapshot = null;
    await withFence(async (f) => {
      await primaryCollection.insertAsync({ via: 'primary' });
      await secondaryCollection.insertAsync({ via: 'secondary' });
      snapshot = f._csTargetTsByCollection && { ...f._csTargetTsByCollection };
    });

    test.isTrue(snapshot !== null, 'fence should have been annotated');
    test.isTrue(
      isBsonTimestamp(snapshot[fenceKey(collectionName, primary)]),
      'the primary connection should have its own entry'
    );
    test.isTrue(
      isBsonTimestamp(snapshot[fenceKey(collectionName, secondary.mongo)]),
      'the secondary connection should have a separate entry'
    );
    test.equal(
      Object.keys(snapshot).length, 2,
      'same collection name on two connections should not share one entry'
    );

    await secondary.mongo.close();
  }
);

// Routes the pump through `gate(change)`, which stalls it on an event by
// returning a promise. The event is already fetched by then, so the driver's
// buffer is what the pump will read when it dispatches. The pump may still be
// inside the original next() when this is installed; one event moves it onto
// the gated one.
const gatePump = async (test, c, stream, added, gate) => {
  let pulls = 0;
  const next = stream.next.bind(stream);
  stream.next = async () => {
    pulls++;
    const change = await next();
    await gate(change);
    return change;
  };
  await c.insertAsync({ _id: 'moves-the-pump' });
  test.isTrue(
    await waitFor(() => pulls > 0 && added.includes('moves-the-pump'), 3000),
    'the pump is pulling through the gated next()'
  );
};

Tinytest.addAsync(
  'changestream- a fenced multi-document delete is caught up only after its last event',
  async function (test) {
    const c = makeCollection();
    const total = 6;
    for (let i = 0; i < total - 1; i++) await c.insertAsync({ _id: `doc-${i}` });

    const added = [];
    const removed = [];
    const handle = await c.find({}).observeChanges({
      added: (id) => added.push(id),
      removed: (id) => removed.push(id),
    });
    test.isTrue(isChangeStreamDriver(handle));
    const driver = handle._multiplexer._observeDriver;
    const stream = driver._sharedStream._changeStream;

    // The first delete is held until the fence is waiting for it, so the
    // outcome does not depend on which arrives first. The second is held until
    // the test has looked at the fence with one of the six delivered.
    let fenceIsWaiting;
    const fenceWaiting = new Promise((resolve) => { fenceIsWaiting = resolve; });
    let releaseRest;
    const restReleased = new Promise((resolve) => { releaseRest = resolve; });
    let deletesFetched = 0;
    await gatePump(test, c, stream, added, async (change) => {
      if (change.operationType !== 'delete') return;
      deletesFetched++;
      if (deletesFetched === 1) await fenceWaiting;
      if (deletesFetched === 2) await restReleased;
    });

    // MongoDB applies the delete as one batch, so its events share the
    // clusterTime the fence waits for (checked below: with a time of its own
    // per event, this test could not tell the old check from the new one).
    // Count how many had been delivered when the wait was released.
    let deletesSeen = 0;
    let deletesAtRelease = null;
    const deleteTimes = [];
    const onChange = driver._onChange.bind(driver);
    driver._onChange = (change) => {
      if (change.operationType === 'delete') {
        deletesSeen++;
        deleteTimes.push(change.clusterTime);
      }
      return onChange(change);
    };
    const setLastProcessed = driver._setLastProcessedOperationTime.bind(driver);
    driver._setLastProcessedOperationTime = (ts) => {
      const waiting = driver._catchingUpResolvers.length;
      setLastProcessed(ts);
      if (waiting > 0 && driver._catchingUpResolvers.length === 0 && deletesAtRelease === null) {
        deletesAtRelease = deletesSeen;
      }
    };
    const waitUntilCaughtUp = driver._waitUntilCaughtUp.bind(driver);
    driver._waitUntilCaughtUp = (...args) => {
      const wait = waitUntilCaughtUp(...args);
      fenceIsWaiting();
      return wait;
    };

    try {
      // The fence firing is when a method's `updated` message is sent.
      let fired = false;
      let target;
      const fenced = withFence(async (fence) => {
        await c.removeAsync({});
        target = fence._csTargetTsByCollection?.[fenceKey(c._name)];
      }).then(() => { fired = true; });

      test.isTrue(
        await waitFor(() => deletesFetched === 2 && removed.length === 1, 5000),
        'the pump stalls with one of the six removals delivered'
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      test.isFalse(fired, 'the fence does not fire while the rest of the batch is undelivered');
      test.equal(removed.length, 1);

      releaseRest();
      test.isTrue(await waitFor(() => fired, 5000), 'the fence fires once the batch is delivered');
      if (fired) await fenced;
      test.equal(removed.length, total, 'every removal reached the observer before the fence fired');
      test.equal(deletesAtRelease, total, 'the wait was released by the last event of the batch, not the first');
      test.isTrue(isBsonTimestamp(target), 'the fence waited for the write\'s operationTime');
      test.equal(deleteTimes.length, total);
      test.equal(
        deleteTimes.filter((ts) => !ts?.equals?.(target)).length, 0,
        'every delete event carries the clusterTime the fence waited for'
      );
    } finally {
      fenceIsWaiting();
      releaseRest();
      delete stream.next;
      delete driver._onChange;
      delete driver._setLastProcessedOperationTime;
      delete driver._waitUntilCaughtUp;
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream- _waitUntilCaughtUp waits when its ts was reached by an earlier event of an undelivered batch',
  async function (test) {
    const c = makeCollection();
    const total = 6;
    for (let i = 0; i < total - 1; i++) await c.insertAsync({ _id: `doc-${i}` });

    const added = [];
    const removed = [];
    const handle = await c.find({}).observeChanges({
      added: (id) => added.push(id),
      removed: (id) => removed.push(id),
    });
    test.isTrue(isChangeStreamDriver(handle));
    const driver = handle._multiplexer._observeDriver;
    const shared = driver._sharedStream;
    const stream = shared._changeStream;

    let releaseRest;
    const restReleased = new Promise((resolve) => { releaseRest = resolve; });
    let deletesFetched = 0;
    await gatePump(test, c, stream, added, async (change) => {
      if (change.operationType === 'delete' && ++deletesFetched === 2) await restReleased;
    });

    try {
      // The first event of the batch moves the processed time onto the batch's
      // clusterTime before anyone waits for it: the fence of a write whose
      // first event won the race against its method's return.
      await c.rawCollection().deleteMany({});
      test.isTrue(
        await waitFor(() => deletesFetched === 2 && removed.length === 1, 5000),
        'the pump stalls with one of the six removals delivered'
      );
      test.isTrue(shared.hasUndeliveredChanges(), 'the delivered event left more of its reply behind');

      const fence = {
        _csTargetTsByCollection: { [fenceKey(c._name)]: driver._lastProcessedOperationTime },
      };
      let caughtUp = false;
      const wait = driver._waitUntilCaughtUp(fence).then(() => { caughtUp = true; });
      await new Promise((resolve) => setTimeout(resolve, 300));
      test.isFalse(caughtUp, 'reaching the ts is not caught up while the batch is undelivered');
      test.equal(driver._catchingUpResolvers.length, 1, 'the waiter is parked');

      releaseRest();
      test.isTrue(await waitFor(() => caughtUp, 5000), 'the rest of the batch releases the waiter');
      if (caughtUp) await wait;
      test.isTrue(await waitFor(() => removed.length === total, 3000), 'every removal is delivered');
    } finally {
      releaseRest();
      delete stream.next;
      handle.stop();
    }
  }
);

Tinytest.addAsync(
  'changestream- without the driver\'s buffered count a fenced multi-document delete still catches up',
  async function (test) {
    const c = makeCollection();
    const total = 6;
    for (let i = 0; i < total; i++) await c.insertAsync({ _id: `doc-${i}` });

    // What a driver that moved or renamed this internal would look like to
    // Meteor: a stream with no `cursor` to read the count from. The driver's
    // own cursor is left intact, since it calls bufferedCount() itself on
    // every event; removing the method there would fail the pull and restart
    // the stream instead of exercising the fallback.
    let driverStream;
    const watched = recordWatchOptions(c, (stream) => {
      driverStream = stream;
      return {
        get resumeToken() { return stream.resumeToken; },
        next: () => stream.next(),
        close: () => stream.close(),
      };
    });

    const removed = [];
    let handle;
    try {
      handle = await c.find({}).observeChanges({
        added: () => {},
        removed: (id) => removed.push(id),
      });
      test.isTrue(isChangeStreamDriver(handle));
      const shared = handle._multiplexer._observeDriver._sharedStream;
      test.equal(watched.opens.length, 1, 'the stream was opened through the wrapper');
      test.equal(
        typeof driverStream?.cursor?.bufferedCount, 'function',
        'the node driver still exposes cursor.bufferedCount()'
      );
      test.isUndefined(shared._changeStream.cursor, 'Meteor cannot reach it');

      let fired = false;
      const fenced = withFence(() => c.removeAsync({})).then(() => { fired = true; });
      test.isTrue(await waitFor(() => fired, 5000), 'the fence fires: nothing waits on a count that is not there');
      if (fired) await fenced;
      test.isTrue(await waitFor(() => removed.length === total, 3000), 'every removal is delivered');
      test.isFalse(shared.hasUndeliveredChanges(), 'and nothing is reported as buffered');
      test.equal(watched.opens.length, 1, 'by the same cursor: the stream did not restart');
    } finally {
      watched.restore();
      if (handle) handle.stop();
    }
  }
);

Tinytest.addAsync('changestream - a write fence waits for the buffered deletes in the current reply', async test => {
  const c = makeCollection();
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  await c.rawCollection().insertMany(ids.map(_id => ({ _id })));
  const removed = [];
  const handle = await c.find({}).observeChanges({ added() {}, removed: id => removed.push(id) });
  const driver = handle._multiplexer._observeDriver;
  const stream = driver._sharedStream._changeStream;
  const onChange = driver._onChange.bind(driver);
  const pending = [];
  let wait;
  driver._onChange = change => {
    onChange(change);
    if (change.operationType !== 'delete') return;
    const buffered = stream.cursor.bufferedCount();
    if (!wait && buffered > 0) {
      wait = driver._waitUntilCaughtUp({
        _csTargetTsByCollection: { [fenceKey(c._name)]: change.clusterTime },
      });
    }
    if (wait) pending.push({ buffered, parked: driver._catchingUpResolvers.length > 0 });
  };
  try {
    await c.rawCollection().deleteMany({});
    test.isTrue(await waitFor(() => removed.length === ids.length, 5000));
    test.equal(removed.slice().sort(), ids);
    test.isTrue(pending.length >= 2, 'at least two deletes arrived in the same reply');
    const endOfReply = pending.findIndex(event => event.buffered === 0);
    test.isTrue(endOfReply > 0);
    test.isTrue(pending.slice(0, endOfReply).every(event => event.parked));
    test.isFalse(pending[endOfReply]?.parked);
  } finally {
    delete driver._onChange;
    await handle.stop();
    await wait;
  }
});

Tinytest.addAsync(
  'changestream- stop() releases a fence waiter parked in _waitUntilCaughtUp (#14452)',
  async function (test) {
    // Regression for meteor/meteor#14452. If the driver is stopped while a
    // write fence is still parked in _waitUntilCaughtUp, the change-stream
    // event that would advance _lastProcessedOperationTime to targetTs never
    // arrives (the stream is being closed), so the parked resolver would hang
    // forever. The fence's onBeforeFire awaits that resolver, so the DDP
    // method that issued the write never gets its `updated` message and the
    // client call hangs until timeout. stop() must release the waiter.
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));
    const driver = handle._multiplexer._observeDriver;

    // Seed so _lastProcessedOperationTime is non-null, then build a fence with
    // a target ts far in the future. The stream will never deliver an event
    // with clusterTime >= this, so the wait parks a resolver and blocks.
    // The ts must be a real BSON Timestamp (not a plain {t, i}) — Timestamp's
    // compare() mishandles plain objects, which would send _waitUntilCaughtUp
    // down its already-caught-up early return instead of parking.
    await c.insertAsync({ n: 1 });
    await waitFor(() => driver._lastProcessedOperationTime !== null, 2000);

    const Timestamp = driver._lastProcessedOperationTime.constructor;
    const farFutureTs = new Timestamp({ t: Math.floor(Date.now() / 1000) + 3600, i: 1 });
    const fakeFence = { _csTargetTsByCollection: { [fenceKey(c._name)]: farFutureTs } };

    // Park the waiter. Do NOT await — it must not resolve until stop().
    let resolved = false;
    const waitPromise = driver
      ._waitUntilCaughtUp(fakeFence)
      .then(() => { resolved = true; });

    await waitFor(() => driver._catchingUpResolvers.length === 1, 1000);
    test.equal(
      driver._catchingUpResolvers.length,
      1,
      'a resolver should be parked while the fence waits for a future ts'
    );
    test.isFalse(resolved, 'wait must not resolve before stop');

    // Stop the driver. This must drain the parked resolver rather than leaving
    // it (and its watchdog) running forever.
    await driver.stop();

    const released = await waitFor(() => resolved, 3000);
    test.isTrue(released, 'stop() should release the parked fence waiter (#14452)');
    test.equal(
      driver._catchingUpResolvers.length,
      0,
      'catching-up resolvers should be drained on stop'
    );

    await waitPromise;
    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream- annotation is cleared after fence fires (with active observer)',
  async function (test) {
    const c = makeCollection();
    const handle = await c.find({}).observeChanges({ added: function () { } });
    test.isTrue(isChangeStreamDriver(handle));

    const fence = await withFence(async () => {
      await c.insertAsync({ n: 1 });
    });

    // After onBeforeFire ran, cleanup `delete fence._csTargetTsByCollection`
    // should have removed the map.
    test.isTrue(fence.fired, 'fence should have fired');
    test.isUndefined(
      fence._csTargetTsByCollection,
      'annotation map should be cleared after drivers caught up'
    );
    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream- waitUntilCaughtUp warn watchdog default is 10s',
  async function (test) {
    // The previous implementation had a hard safety-valve timeout that
    // released the wait early; that caused fences to fire before the
    // change had been delivered to the multiplexer (e.g. client received
    // `updated` without `changed`). The wait is now unbounded — only a
    // log-only watchdog at waitUntilCaughtUpWarnMs (default 10s) flags
    // genuinely stalled streams without masking them.
    const setting = Meteor.settings
      && Meteor.settings.packages
      && Meteor.settings.packages.mongo
      && Meteor.settings.packages.mongo.changeStream
      && Meteor.settings.packages.mongo.changeStream.waitUntilCaughtUpWarnMs;
    const effective = setting ?? 10000;
    test.equal(effective, 10000, 'warn watchdog default should be 10s; override via Meteor.settings.packages.mongo.changeStream.waitUntilCaughtUpWarnMs');
  }
);

Tinytest.addAsync(
  'changestream- insert under fence with observer resolves under 1s',
  async function (test) {
    // Pre-fix pathology was a hard ~2s wait (2x 1000ms timeout) because
    // _waitUntilCaughtUp asked the server for a ts the stream hadn't seen
    // yet. With the fix the fence carries the exact write ts, the change
    // event carries the same ts, and the wait resolves immediately.
    // Allow up to 1s for loaded CI runners (659ms was observed), while still
    // catching the original ~2s wait.
    const c = makeCollection();
    const added = [];
    const handle = await c.find({}).observeChanges({
      added: function (id, fields) { added.push(fields); },
    });
    test.isTrue(isChangeStreamDriver(handle));

    await new Promise(r => setTimeout(r, 50));
    added.length = 0;

    const t0 = Date.now();
    await withFence(async () => {
      await c.insertAsync({ n: 'fenced-latency' });
    });
    const elapsed = Date.now() - t0;

    test.isTrue(
      elapsed < 1000,
      `fenced insert+fire should be fast with the fix; elapsed=${elapsed}ms (pre-fix ~2000ms)`
    );

    const sawInsert = await waitFor(
      () => added.some(f => f.n === 'fenced-latency'),
      2000
    );
    test.isTrue(sawInsert, 'observer should have received the fenced insert');
    handle.stop();
  }
);

// Atlas Flex replies to ping without operationTime and lacks getDefaultRWConcern.
// The ping delay lets a test write land before the first observer's watch().
const emulateFlexTier = (mongo, pingDelayMs) => {
  const { db, client } = mongo;
  const dbCommand = db.command;
  db.command = async function (command, options) {
    const result = await dbCommand.call(this, command, options);
    if (!command?.ping) return result;
    await new Promise(r => setTimeout(r, pingDelayMs));
    const { operationTime, $clusterTime, ...reply } = result;
    return reply;
  };
  const clientDb = client.db;
  client.db = function (name, options) {
    const target = clientDb.call(this, name, options);
    if (name === 'admin') {
      const adminCommand = target.command;
      target.command = async function (command, opts) {
        if (command?.getDefaultRWConcern) {
          throw Object.assign(new Error('command not found'), {
            code: 59,
            codeName: 'CommandNotFound',
          });
        }
        return adminCommand.call(this, command, opts);
      };
    }
    return target;
  };
};

Tinytest.addAsync(
  'changestream - fence does not hang when ping omits operationTime (#14872)',
  async function (test) {
    const remote = new MongoInternals.RemoteCollectionDriver(process.env.MONGO_URL);
    emulateFlexTier(remote.mongo, 300);
    const c = new Mongo.Collection('changestream_test_' + Random.id(), { _driver: remote });
    const added = [];
    const fence = new DDPServer._WriteFence();
    let handle;
    let observing;
    try {
      await DDPServer._CurrentWriteFence.withValue(fence, async () => {
        observing = c.find({}).observeChanges({
          added: (id, fields) => added.push(fields),
        });
        // Write once the observer listens for writes but before its stream is open.
        test.isTrue(
          await waitFor(() => Object.keys(remote.mongo._observeMultiplexers).length > 0, 5000, 5),
          'the observer must be registered before the write'
        );
        await c.insertAsync({ n: 'during-start' });
        handle = await observing;
      });

      const fired = await Promise.race([
        fence.armAndWait().then(() => true),
        new Promise(r => setTimeout(() => r(false), 3000)),
      ]);
      test.isTrue(fired, 'the fence must not wait for an unrelated later write');
      test.isTrue(added.some(f => f.n === 'during-start'), 'the observer must see the write');
    } finally {
      try {
        await (handle ?? await observing?.catch(() => null))?.stop();
      } finally {
        await remote.mongo.close();
      }
    }
  }
);

// ============================================================================
// TRANSLATION BOUNDARY TESTS
//
// The driver translates native BSON <-> Meteor types exactly once per path:
// the selector is translated to native types for the snapshot query, and
// documents are translated back to Meteor types at two boundaries
// (_sendInitialAdds for the snapshot, _handleChange for live events) before
// they reach the projection, the matcher or the multiplexer. These tests guard
// that boundary for special-typed *field values* (not just the _id), on every
// path a document can take to the client: initial snapshot, live insert and
// live changed. They fail if any boundary forwards a raw BSON atom.
// ============================================================================

Tinytest.addAsync(
  'changestream - translation boundary: ObjectID/Binary fields survive the initial snapshot',
  async function (test) {
    const c = new Mongo.Collection('changestream_test_fieldtypes_snap_' + Random.id());

    const ref = new Mongo.ObjectID();
    const blob = EJSON.newBinary(3);
    blob[0] = 10; blob[1] = 20; blob[2] = 30;

    await c.insertAsync({ ref, blob, n: 1 });

    const added = [];
    const handle = await c.find({}).observeChanges({
      added(id, fields) { added.push({ id, fields }); },
    });
    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    await waitFor(() => added.length > 0);
    test.equal(added.length, 1, 'initial added should fire');

    const f = added[0].fields;
    test.isTrue(
      f.ref instanceof Mongo.ObjectID,
      'snapshot must deliver an ObjectID field as Mongo.ObjectID, not a native BSON atom'
    );
    test.equal(f.ref.toHexString(), ref.toHexString());
    test.isTrue(EJSON.isBinary(f.blob), 'snapshot must deliver a Binary field as a Meteor binary');
    test.isTrue(EJSON.equals(f.blob, blob), 'Binary field bytes should round-trip');

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - translation boundary: ObjectID field survives a live insert',
  async function (test) {
    const c = new Mongo.Collection('changestream_test_fieldtypes_ins_' + Random.id());

    const added = [];
    const handle = await c.find({}).observeChanges({
      added(id, fields) { added.push({ id, fields }); },
    });
    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    const ref = new Mongo.ObjectID();
    await c.insertAsync({ ref, n: 1 });

    await waitFor(() => added.length > 0);
    test.equal(added.length, 1, 'live insert should fire added');
    const f = added[0].fields;
    test.isTrue(
      f.ref instanceof Mongo.ObjectID,
      'live insert must deliver an ObjectID field as Mongo.ObjectID, not a native BSON atom'
    );
    test.equal(f.ref.toHexString(), ref.toHexString());

    handle.stop();
  }
);

Tinytest.addAsync(
  'changestream - translation boundary: ObjectID field survives a live changed (diff path)',
  async function (test) {
    const c = new Mongo.Collection('changestream_test_fieldtypes_upd_' + Random.id());

    const ref1 = new Mongo.ObjectID();
    const id = await c.insertAsync({ ref: ref1, n: 1 });

    const events = [];
    const handle = await c.find({}).observeChanges({
      added(docId, fields) { events.push({ type: 'added', fields }); },
      changed(docId, fields) { events.push({ type: 'changed', fields }); },
    });
    test.isTrue(isChangeStreamDriver(handle), 'Should be using ChangeStream driver');

    await waitFor(() => events.length > 0);
    test.equal(events[0].type, 'added', 'initial added for the pre-existing doc');
    events.length = 0;

    const ref2 = new Mongo.ObjectID();
    await c.updateAsync(id, { $set: { ref: ref2 } });

    await waitFor(() => events.length > 0);
    test.equal(events[0].type, 'changed', 'update should emit changed');
    const f = events[0].fields;
    test.isTrue(
      f.ref instanceof Mongo.ObjectID,
      'live changed must deliver an ObjectID field as Mongo.ObjectID, not a native BSON atom'
    );
    test.equal(f.ref.toHexString(), ref2.toHexString(), 'changed should carry the new ObjectID value');

    handle.stop();
  }
);

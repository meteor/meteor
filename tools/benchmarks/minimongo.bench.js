// Minimongo runs client-side queries, and on the server its Matcher, Sorter
// and modifier code drive the oplog observe driver.
import "./meteor-env.js";
import { test } from "vitest";
import { makeDocs } from "./fixtures.js";

const docs = makeDocs(1000);

const selectors = {
  equality: { status: "published" },
  range: { score: { $gte: 250, $lt: 750 }, rating: { $gt: 2 } },
  "nested path and $in": { "author.profile.country": { $in: ["fr", "jp"] }, tags: "tech" },
  "$or and $elemMatch": {
    $or: [
      { status: "review", "author.profile.verified": true },
      { comments: { $elemMatch: { votes: { $gte: 15 } } } },
    ],
  },
  regex: { title: /number 9\d*$/ },
};

const modifier = {
  $set: { status: "archived", "author.profile.verified": true },
  $inc: { score: 5 },
  $push: { tags: "updated" },
  $currentDate: { updatedAt: true },
};

function fillCollection() {
  const collection = new LocalCollection();
  for (const doc of docs) collection.insert(doc);
  return collection;
}

const collection = fillCollection();

test("Matcher", async ({ bench }) => {
  for (const [name, selector] of Object.entries(selectors)) {
    const matcher = new Minimongo.Matcher(selector);
    await bench(`documentMatches 1000 docs (${name})`, () => {
      let count = 0;
      for (const doc of docs) if (matcher.documentMatches(doc).result) count++;
      return count;
    }).run();
  }

  await bench("compile selectors", () => {
    for (const selector of Object.values(selectors)) new Minimongo.Matcher(selector);
  }).run();
});

test("Sorter", async ({ bench }) => {
  const sorter = new Minimongo.Sorter({ status: 1, score: -1, "author.name": 1 });
  const comparator = sorter.getComparator();
  await bench("sort 1000 docs on 3 keys", () => {
    docs.slice().sort(comparator);
  }).run();
});

test("modifiers", async ({ bench }) => {
  const targets = docs.slice(0, 100).map((doc) => EJSON.clone(doc));
  await bench("_modify 100 docs", () => {
    for (const doc of targets) LocalCollection._modify(EJSON.clone(doc), modifier);
  }).run();

  const projection = LocalCollection._compileProjection({ title: 1, "author.name": 1, tags: 1 });
  await bench("project 1000 docs", () => {
    for (const doc of docs) projection(doc);
  }).run();
});

test("LocalCollection", async ({ bench }) => {
  await bench("insert 1000 docs", () => {
    fillCollection();
  }).run();

  await bench("find with selector, sort and limit", () => {
    collection
      .find(selectors.range, { sort: { score: -1, createdAt: 1 }, limit: 20 })
      .fetch();
  }).run();

  await bench("find by _id 100 times", () => {
    for (let i = 0; i < 100; i++) collection.findOne(docs[i * 10]._id);
  }).run();

  // The update changes the documents it matches, so each iteration gets a
  // fresh collection.
  let updated;
  await bench(
    "update many docs with modifiers",
    { beforeEach: () => (updated = fillCollection()) },
    () => {
      updated.update(selectors.equality, modifier, { multi: true });
    },
  ).run();

  await bench("observeChanges on an ordered query while inserting", () => {
    const observed = new LocalCollection();
    let changes = 0;
    const handle = observed
      .find({ status: { $ne: "draft" } }, { sort: { score: -1 }, limit: 50 })
      .observeChanges({
        addedBefore: () => changes++,
        movedBefore: () => changes++,
        removed: () => changes++,
      });
    for (let i = 0; i < 200; i++) observed.insert(docs[i]);
    handle.stop();
  }).run();
});

// DiffSequence computes the added/changed/moved/removed callbacks when an
// observed query reruns: polling observe drivers on the server, and minimongo
// on the client.
import "./meteor-env.js";
import { test } from "vitest";
import { createRng, makeDocs } from "./fixtures.js";

const oldResults = makeDocs(1000);

// The next result set: a few removed, inserted, moved and changed documents.
const rng = createRng(7);
const newResults = oldResults
  .filter(() => rng() > 0.05)
  .map((doc) => (rng() < 0.1 ? { ...doc, score: doc.score + 1, tags: [...doc.tags, "edited"] } : doc));
newResults.push(...makeDocs(50, 99));
for (let i = 0; i < 30; i++) {
  const from = Math.floor(rng() * newResults.length);
  const to = Math.floor(rng() * newResults.length);
  newResults.splice(to, 0, ...newResults.splice(from, 1));
}

function toIdMap(results) {
  const map = new IdMap();
  for (const doc of results) map.set(doc._id, doc);
  return map;
}
const oldMap = toIdMap(oldResults);
const newMap = toIdMap(newResults);

let callbacks = 0;
const count = () => callbacks++;
const orderedObserver = { addedBefore: count, movedBefore: count, changed: count, removed: count };
const unorderedObserver = { added: count, changed: count, removed: count };

test("DiffSequence", async ({ bench }) => {
  await bench("diffQueryOrderedChanges 1000 docs", () => {
    DiffSequence.diffQueryOrderedChanges(oldResults, newResults, orderedObserver);
  }).run();

  await bench("diffQueryUnorderedChanges 1000 docs", () => {
    DiffSequence.diffQueryUnorderedChanges(oldMap, newMap, unorderedObserver);
  }).run();

  const changedPairs = newResults.slice(0, 200).map((doc) => [doc, oldMap.get(doc._id) ?? {}]);
  await bench("makeChangedFields 200 docs", () => {
    for (const [newDoc, oldDoc] of changedPairs) DiffSequence.makeChangedFields(newDoc, oldDoc);
  }).run();
});

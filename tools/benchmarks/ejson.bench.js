// EJSON serializes every DDP message and clones documents in minimongo and the
// server's merge box.
import "./meteor-env.js";
import { test } from "vitest";
import { makeDocs } from "./fixtures.js";

const docs = makeDocs(100);
for (const [i, doc] of docs.entries()) {
  if (i % 10 === 0) doc.avatar = new Uint8Array(64).fill(i);
}
const serialized = EJSON.stringify(docs);
const copy = EJSON.parse(serialized);

test("EJSON", async ({ bench }) => {
  await bench("stringify 100 docs", () => {
    EJSON.stringify(docs);
  }).run();

  await bench("parse 100 docs", () => {
    EJSON.parse(serialized);
  }).run();

  await bench("clone 100 docs", () => {
    EJSON.clone(docs);
  }).run();

  await bench("equals 100 docs", () => {
    if (!EJSON.equals(docs, copy)) throw new Error("documents differ");
  }).run();

  await bench("toJSONValue 100 docs", () => {
    EJSON.toJSONValue(docs);
  }).run();
});

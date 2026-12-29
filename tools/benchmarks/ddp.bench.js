// Every DDP message a client or server sends or receives goes through
// stringifyDDP / parseDDP.
import "./meteor-env.js";
import { test } from "vitest";
import { makeDocs } from "./fixtures.js";

const docs = makeDocs(100);

const addedMessages = docs.map(({ _id, ...fields }) => ({
  msg: "added",
  collection: "posts",
  id: _id,
  fields,
}));
const changedMessages = docs.map((doc) => ({
  msg: "changed",
  collection: "posts",
  id: doc._id,
  fields: { score: doc.score + 1, updatedAt: new Date(Date.UTC(2025, 0, 1)) },
}));
const methodMessage = {
  msg: "method",
  id: "42",
  method: "posts.insert",
  params: [docs[0], { notify: true, at: new Date(Date.UTC(2025, 0, 1)) }],
  randomSeed: "a1b2c3d4e5f6",
};

const addedWire = addedMessages.map((message) => DDPCommon.stringifyDDP(message));
const changedWire = changedMessages.map((message) => DDPCommon.stringifyDDP(message));
const methodWire = DDPCommon.stringifyDDP(methodMessage);

test("DDP", async ({ bench }) => {
  await bench("stringify 100 added messages", () => {
    for (const message of addedMessages) DDPCommon.stringifyDDP(message);
  }).run();

  await bench("parse 100 added messages", () => {
    for (const message of addedWire) DDPCommon.parseDDP(message);
  }).run();

  await bench("stringify 100 changed messages", () => {
    for (const message of changedMessages) DDPCommon.stringifyDDP(message);
  }).run();

  await bench("parse 100 changed messages", () => {
    for (const message of changedWire) DDPCommon.parseDDP(message);
  }).run();

  await bench("stringify method message", () => {
    DDPCommon.stringifyDDP(methodMessage);
  }).run();

  await bench("parse method message", () => {
    DDPCommon.parseDDP(methodWire);
  }).run();
});

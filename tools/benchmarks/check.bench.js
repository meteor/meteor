// check() validates the arguments of methods and publications on every call.
import "./meteor-env.js";
import { test } from "vitest";
import { makeDocs } from "./fixtures.js";

const docs = makeDocs(100);

const postPattern = {
  _id: String,
  title: String,
  status: Match.OneOf("draft", "published", "archived", "review"),
  score: Match.Integer,
  rating: Number,
  tags: [String],
  createdAt: Date,
  author: {
    name: String,
    profile: Match.ObjectIncluding({ country: String, verified: Boolean }),
  },
  comments: [{ by: String, votes: Match.Integer, text: String }],
};

const optionsPattern = Match.Maybe({
  limit: Match.Optional(Match.Where((n) => Number.isInteger(n) && n > 0)),
  sort: Match.Optional(Object),
});

// Every document fails this pattern on `score`.
const failingPattern = { ...postPattern, score: String };

test("check", async ({ bench }) => {
  await bench("check 100 docs against a nested pattern", () => {
    for (const doc of docs) check(doc, postPattern);
  }).run();

  await bench("check method arguments", () => {
    for (const doc of docs) {
      check(doc._id, String);
      check({ limit: 10, sort: { score: -1 } }, optionsPattern);
    }
  }).run();

  await bench("Match.test 100 docs that fail", () => {
    for (const doc of docs) Match.test(doc, failingPattern);
  }).run();
});

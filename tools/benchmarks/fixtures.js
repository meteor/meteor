// Deterministic data shared by the benchmarks, so every run measures the same
// work.

// mulberry32: a small seeded PRNG.
export function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ID_CHARS = "23456789ABCDEFGHJKLMNPQRSTWXYZabcdefghijkmnopqrstuvwxyz";
const STATUSES = ["draft", "published", "archived", "review"];
const TAGS = ["news", "sport", "tech", "music", "travel", "food", "art", "science"];

export function makeId(rng) {
  let id = "";
  for (let i = 0; i < 17; i++) id += ID_CHARS[Math.floor(rng() * ID_CHARS.length)];
  return id;
}

// A document shaped like a typical app collection entry: nested objects,
// arrays, dates and numbers.
export function makeDoc(rng, index) {
  const tagCount = 1 + Math.floor(rng() * 4);
  const tags = [];
  for (let i = 0; i < tagCount; i++) tags.push(TAGS[Math.floor(rng() * TAGS.length)]);
  return {
    _id: makeId(rng),
    title: `Post number ${index}`,
    status: STATUSES[Math.floor(rng() * STATUSES.length)],
    score: Math.floor(rng() * 1000),
    rating: Math.round(rng() * 50) / 10,
    tags,
    createdAt: new Date(Date.UTC(2024, 0, 1) + Math.floor(rng() * 365 * 86400000)),
    author: {
      name: `Author ${Math.floor(rng() * 50)}`,
      profile: { country: ["fr", "us", "br", "jp"][Math.floor(rng() * 4)], verified: rng() > 0.5 },
    },
    comments: Array.from({ length: Math.floor(rng() * 4) }, (_, i) => ({
      by: `user${Math.floor(rng() * 100)}`,
      votes: Math.floor(rng() * 20),
      text: `Comment ${i}`,
    })),
  };
}

export function makeDocs(count, seed = 42) {
  const rng = createRng(seed);
  return Array.from({ length: count }, (_, i) => makeDoc(rng, i));
}

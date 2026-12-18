# Benchmarks

CPU benchmarks for the hot paths of core Meteor packages, run on every pull
request by [CodSpeed](https://codspeed.io) (`.github/workflows/codspeed.yml`).
CodSpeed measures them in CPU simulation, so results are stable enough to flag
small regressions, and posts a report on the pull request.

| File | What it measures |
| --- | --- |
| `ejson.bench.js` | `EJSON.stringify`, `parse`, `clone`, `equals`, `toJSONValue` |
| `ddp.bench.js` | `DDPCommon.stringifyDDP` / `parseDDP` for `added`, `changed` and `method` messages |
| `minimongo.bench.js` | Selector matching, sorting, modifiers, projections, `LocalCollection` insert/find/update/observeChanges |
| `diff-sequence.bench.js` | Ordered and unordered query diffs, `makeChangedFields` |
| `check.bench.js` | `check()` and `Match.test` on nested patterns |
| `constraint-solver.bench.js` | Package version resolution for a real app and for a large catalog |

The benchmarks load the package sources directly, without building an app.
`meteor-env.js` emulates the package scopes that Meteor's linker creates: it
defines the package exports as globals and resolves `meteor/*` imports. When a
benchmarked package starts to use a new global or `meteor/*` import, add it
there.

This folder has its own `package.json` for the same reason as
`tools/unit-tests`: its dependencies must not reach the root `node_modules/`,
which is used to build the dev bundle. It needs Node.js 22.15 or later for
`module.registerHooks`.

From the repository root:

```sh
# Install dependencies (first time)
npm run install:bench

# Run all benchmarks (plain timings when not run under CodSpeed)
npm run bench

# Run one file
npm run bench -- minimongo

# Measure like CI, with the CodSpeed CLI (https://codspeed.io/docs/cli)
codspeed run --mode simulation -- npm run bench
```

Benchmarks use the Vitest 5 `bench` fixture; see the
[CodSpeed Vitest guide](https://codspeed.io/docs/benchmarks/nodejs/vitest).
Keep each benchmark deterministic: build its inputs with `fixtures.js`, outside
the measured function, and give mutating benchmarks a fresh input in
`beforeEach`.

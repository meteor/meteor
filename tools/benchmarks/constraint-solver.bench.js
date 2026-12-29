// The constraint solver picks package versions whenever an app's packages
// change (`meteor add`, `meteor update`, the first `meteor run`).
import { runLegacyFiles } from "./meteor-env.js";
import { test } from "vitest";

// Test data from the constraint-solver package: SLOW_TEST_DATA is the solver
// input of a real Meteor app, railsGems a large catalog of Ruby gems.
runLegacyFiles("constraint-solver", ["slow-test-data.js", "gem-test-data.js"]);

const CS = ConstraintSolver;

// An indexed catalog, so the benchmark measures the solver rather than a
// linear scan of the gem list.
function makeCatalog(gems) {
  const recordsByName = new Map();
  for (const gem of gems) {
    if (!PackageVersion.getValidServerVersion(gem.number)) continue;
    const dependencies = {};
    for (const [name, constraint] of gem.dependencies) {
      dependencies[name] = { constraint, references: [{ arch: "web" }, { arch: "os" }] };
    }
    if (!recordsByName.has(gem.name)) recordsByName.set(gem.name, []);
    recordsByName.get(gem.name).push({ packageName: gem.name, version: gem.number, dependencies });
  }
  for (const records of recordsByName.values()) {
    records.sort((a, b) => PackageVersion.compare(a.version, b.version));
  }
  return {
    getSortedVersionRecords: (name) => recordsByName.get(name) ?? [],
    getVersion: (name, version) =>
      recordsByName.get(name)?.find((record) => record.version === version) ?? null,
  };
}

const railsCatalog = makeCatalog(railsGems);

test("constraint solver", async ({ bench }) => {
  await bench("resolve a Meteor app's packages", async () => {
    const input = CS.Input.fromJSONable(SLOW_TEST_DATA);
    const { answer } = await CS.PackagesResolver._resolveWithInput(input);
    if (answer.meteor !== "1.1.4") throw new Error("unexpected solution");
  }).run();

  await bench("resolve rails 4.0.4 in a gem catalog", async () => {
    const resolver = new CS.PackagesResolver(railsCatalog);
    const { answer } = await resolver.resolve(
      ["rails"],
      [PackageVersion.parsePackageConstraint("rails@4.0.4")],
    );
    if (answer.rails !== "4.0.4") throw new Error("unexpected solution");
  }).run();
});

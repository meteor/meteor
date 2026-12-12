import assert from "assert";
// Resolved from this package's node_modules directory (issue #14784).
import * as esmOnlySyntax from "esm-only-syntax";
// These also use top-level await, so Node can only import them
// asynchronously.
import * as esmOnlySyntaxTLA from "esm-only-syntax-tla";
import * as esmOnlySyntaxAsyncDep from "esm-only-syntax-tla/async-dependency.js";

import * as common from "./common";
assert.strictEqual(common.ModulesTestPackage, "loaded");

export { ModulesTestPackage } from "./common";

export const where = "server";
export { esmOnlySyntax, esmOnlySyntaxTLA, esmOnlySyntaxAsyncDep };
await common.checkWhere(where);

ServerPackageVar = "server";
common.checkPackageVars();

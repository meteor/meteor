const path = require("path");
const root = path.resolve(__dirname, "../..");

// Enable the Reify module runtime: Module.prototype.{link,export,...}.
// The same runtime.js code is used by server code (see boot.js).
require("../static-assets/server/runtime.js")({
  wrapCompiler(compile, version) {
    // Load the config after Reify enables module.link. In a published tool
    // Babel can introduce helper imports even in plain CommonJS modules.
    const { shouldCache, wrapToolCompiler } = require("./tool-runtime-cache");
    return shouldCache() ? wrapToolCompiler(root, compile, version) : compile;
  },
});

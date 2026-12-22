const path = require("path");
const root = path.resolve(__dirname, "../..");

// Enable the Reify module runtime: Module.prototype.{link,export,...}.
// The same runtime.js code is used by server code (see boot.js).
require("../static-assets/server/runtime.js")({
  wrapCompiler(compile, version) {
    // Load the config after Reify enables module.link. In a published tool
    // Babel can introduce helper imports even in plain CommonJS modules.
    const { getToolModernConfig, shouldCache, wrapToolCompiler } = require("./tool-runtime-cache");
    const modern = getToolModernConfig();
    const native = !!modern.rustReify;
    const compileTool = content => compile(content, native);
    return shouldCache(modern)
      ? wrapToolCompiler(root, compileTool, `${version}:${native}`)
      : compileTool;
  },
});

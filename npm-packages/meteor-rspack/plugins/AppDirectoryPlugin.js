const path = require('node:path');
const { isInAppDirectory, resourcePath } = require('../lib/ignore');

// An empty object is valid both as JavaScript and as JSON.
const emptyModule = require.resolve('../lib/empty.json');

class AppDirectoryPlugin {
  constructor({ projectDir, isClient }) {
    this.projectDir = projectDir;
    this.target = isClient ? 'client' : 'server';
    this.excluded = isClient ? 'server' : 'client';
  }

  apply(compiler) {
    const { NormalModuleReplacementPlugin, WebpackError } = compiler.webpack;
    const { projectDir, excluded } = this;

    // Apply the rule to the resolved app file, including aliased imports.
    new NormalModuleReplacementPlugin(
      new RegExp('[\\\\/]' + excluded + '[\\\\/]'),
      ({ createData }) => {
        if (createData && isInAppDirectory(projectDir, createData.resource, excluded)) {
          createData.resource = emptyModule;
        }
      }
    ).apply(compiler);

    // Read the resolved graph so a fresh process also warns on a cached build.
    // In watch mode report a pair again only if it disappeared and came back.
    let previous = new Set();
    compiler.hooks.thisCompilation.tap('AppDirectoryPlugin', compilation => {
      compilation.hooks.finishModules.tap('AppDirectoryPlugin', modules => {
        const current = this.getWarnings(compilation, modules);
        for (const message of current) {
          if (!previous.has(message)) compilation.warnings.push(new WebpackError(message));
        }
        previous = current;
      });
    });
  }

  getWarnings(compilation, modules) {
    const messages = new Set();
    // Skip the module walk in apps with no replacements.
    if (!compilation.fileDependencies.has(emptyModule)) return messages;

    const { projectDir, excluded, target } = this;
    const relative = resource =>
      path.relative(projectDir, resourcePath(resource)).split(path.sep).join('/');
    for (const mod of modules) {
      if (mod.resource !== emptyModule || !mod.userRequest) continue;
      if (!isInAppDirectory(projectDir, mod.userRequest, excluded)) continue;

      const file = relative(mod.userRequest);
      for (const { originModule } of compilation.moduleGraph.getIncomingConnections(mod)) {
        if (!originModule?.resource) continue;
        const importer = relative(originModule.resource);
        messages.add(
          `Meteor excluded ${excluded}-only file ${file} from the ${target} bundle (imported by ${importer}).`
        );
      }
    }
    return messages;
  }
}

module.exports = { AppDirectoryPlugin };

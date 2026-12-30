const path = require('node:path');
const {
  isExcludedAppDirectory,
  requestDirectory,
  resourcePath,
} = require('../lib/ignore');

// A data URI needs no file path, so it builds the same in any project directory.
const STUB = 'data:text/javascript;meteor-excluded=';
const STUB_FILE = /^data:text\/javascript;meteor-excluded=([^,]*),/;
const MARKER = 'meteor-app-excluded';
const MARKER_PARAM = new RegExp(`[?&]${MARKER}=([^&#]*)`);

function withQuery(request, param) {
  const start = request.lastIndexOf('!') + 1;
  const resource = request.slice(start);
  const hash = resource.indexOf('#');
  const end = hash === -1 ? resource.length : hash;
  const separator = resource.slice(0, end).includes('?') ? '&' : '?';
  return request.slice(0, start + end) + separator + param + resource.slice(end);
}

class AppDirectoryPlugin {
  constructor({ projectDir, isClient }) {
    this.projectDir = projectDir;
    this.target = isClient ? 'client' : 'server';
    this.excluded = isClient ? 'server' : 'client';
  }

  apply(compiler) {
    const { NormalModuleReplacementPlugin, WebpackError } = compiler.webpack;
    const { projectDir, target } = this;
    const folders = target === 'client' ? 'server|private' : 'client';
    const pattern = new RegExp(`(?:^|[\\\\/])(?:${folders})(?:[\\\\/]|$)`);
    const isExcludedFile = file =>
      path.isAbsolute(file) &&
      isExcludedAppDirectory(projectDir, path.dirname(file), target);
    const relative = file =>
      path.relative(projectDir, file).split(path.sep).join('/');
    const resolveFile = (context, request) => {
      const resolver = compiler.resolverFactory.get('normal', { symlinks: false });
      try {
        return resolver.resolveSync({}, context, request);
      } catch {
        // Leave unresolved requests to Rspack's normal diagnostics.
        return false;
      }
    };
    // A fresh process can restore excluded modules from the persistent cache.
    let replaced = true;

    // Check the path as imported, like Meteor, and the path Rspack resolved.
    new NormalModuleReplacementPlugin(
      new RegExp(`${pattern.source}|[?&]${MARKER}=`),
      data => {
        const { createData } = data;
        if (!createData) {
          const directory = requestDirectory(projectDir, data.context, data.request, resolveFile);
          if (directory && isExcludedAppDirectory(projectDir, directory, target)) {
            const param = `${MARKER}=${encodeURIComponent(relative(directory))}`;
            data.request = withQuery(data.request, param);
          }
          return;
        }

        const file = resourcePath(createData.resource);
        const marked = createData.resource.match(MARKER_PARAM);
        if (!marked && !isExcludedFile(file)) return;
        const directory = marked
          ? decodeURIComponent(marked[1])
          : relative(path.dirname(file));
        const label = path.posix.join(directory, path.basename(file));
        createData.resource = `${STUB}${encodeURIComponent(label)},`;
        replaced = true;
      }
    ).apply(compiler);

    // Keep the app's loaders and module types away from excluded files.
    const rules = compiler.options.module.rules || [];
    compiler.options.module.rules = [
      {
        oneOf: [
          { resource: { and: [pattern, isExcludedFile] }, type: 'javascript/auto' },
          { resourceQuery: MARKER_PARAM, type: 'javascript/auto' },
          { rules },
        ],
      },
    ];

    // In watch mode report a pair again only if it disappeared and came back.
    let previous = new Set();
    compiler.hooks.thisCompilation.tap('AppDirectoryPlugin', compilation => {
      compilation.hooks.finishModules.tap('AppDirectoryPlugin', modules => {
        const current =
          replaced || previous.size > 0
            ? this.getWarnings(compilation, modules)
            : new Set();
        replaced = false;
        for (const message of current) {
          if (!previous.has(message)) compilation.warnings.push(new WebpackError(message));
        }
        previous = current;
      });
    });
  }

  getWarnings(compilation, modules) {
    const { projectDir, excluded, target } = this;
    const messages = new Set();
    const origins = mod =>
      compilation.moduleGraph.getIncomingConnections(mod).map(c => c.originModule);
    // Name the file behind a require.context or a template import() context.
    const addImporters = (importers, mod, depth = 0) => {
      const parents = origins(mod);
      if (parents.length === 0) importers.add('an entry point');
      for (const parent of parents) {
        if (!parent) {
          importers.add('an entry point');
        } else if (parent.resource) {
          const file = resourcePath(parent.resource);
          importers.add(
            path.isAbsolute(file)
              ? path.relative(projectDir, file).split(path.sep).join('/')
              : file
          );
        } else if (depth === 0) {
          addImporters(importers, parent, 1);
        } else {
          importers.add(parent.readableIdentifier());
        }
      }
      return importers;
    };

    for (const mod of modules) {
      const stub = mod.resource?.match(STUB_FILE);
      if (!stub) continue;
      const file = decodeURIComponent(stub[1]);
      for (const importer of addImporters(new Set(), mod)) {
        messages.add(
          `Meteor excluded ${excluded}-only file ${file} from the ${target} bundle (imported by ${importer}).`
        );
      }
    }
    return messages;
  }
}

module.exports = { AppDirectoryPlugin };

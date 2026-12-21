const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { AppDirectoryPlugin } = require('../plugins/AppDirectoryPlugin');

const projectDir = path.resolve('workspace', 'app');
const emptyModule = require.resolve('../lib/empty.json');

// Exercise the same plugin across compilations without installing Rspack's peers.
function createCompiler(target) {
  let onCompilation;
  let replace;
  class NormalModuleReplacementPlugin {
    constructor(pattern, callback) {
      replace = createData => {
        if (pattern.test(createData.resource)) callback({ createData });
      };
    }
    apply() {}
  }
  new AppDirectoryPlugin({ projectDir, isClient: target === 'client' }).apply({
    webpack: { NormalModuleReplacementPlugin, WebpackError: Error },
    hooks: { thisCompilation: { tap: (_, callback) => { onCompilation = callback; } } },
  });

  return (files, importers = ['imports/shared.js']) => {
    const modules = files.map(file => {
      const resource = path.resolve(projectDir, file);
      const mod = { resource, userRequest: resource };
      replace(mod);
      return mod;
    });
    const warnings = [];
    onCompilation({
      fileDependencies: new Set(modules.map(mod => mod.resource)),
      hooks: { finishModules: { tap: (_, callback) => callback(modules) } },
      moduleGraph: {
        getIncomingConnections: () => importers.map(file => ({
          originModule: { resource: path.resolve(projectDir, file) },
        })),
      },
      warnings,
    });
    return warnings.map(warning => warning.message);
  };
}

for (const target of ['client', 'server']) {
  const excluded = target === 'client' ? 'server' : 'client';
  const file = `imports/api/${excluded}/data.js`;

  test(`${target} builds stay quiet for allowed imports`, () => {
    const compile = createCompiler(target);
    assert.deepEqual(compile([
      `imports/${target}/main.js`,
      'imports/shared.js',
      `imports/${excluded}-shared/data.js`,
      `node_modules/pkg/${excluded}/index.js`,
      `../sibling/${excluded}/index.js`,
      emptyModule,
    ]), []);
  });

  test(`${target} builds warn once per excluded file and importer until corrected`, () => {
    const compile = createCompiler(target);
    const message = importer =>
      `Meteor excluded ${excluded}-only file ${file} from the ${target} bundle (imported by ${importer}).`;
    const shared = 'imports/shared.js';
    const other = 'imports/other.js';
    assert.deepEqual(compile([file, file + '?raw'], [shared, shared]), [message(shared)]);
    assert.deepEqual(compile([file]), []);
    assert.deepEqual(compile([file], [shared, other]), [message(other)]);
    assert.deepEqual(compile([]), []);
    assert.deepEqual(compile([file]), [message(shared)]);
  });
}

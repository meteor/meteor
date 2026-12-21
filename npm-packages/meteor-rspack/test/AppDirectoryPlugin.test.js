const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { AppDirectoryPlugin } = require('../plugins/AppDirectoryPlugin');

const projectDir = path.resolve('workspace', 'app#1');
const appFile = file => path.join(projectDir, file);
// Rspack escapes a literal # in a resolved path with a zero-width space.
const resolved = file => file.replace(/#/g, '\u200b#');

// Exercise the plugin's Rspack hooks without installing Rspack's peers.
function createCompiler(target, rules = []) {
  let onCompilation;
  let replacement;
  class NormalModuleReplacementPlugin {
    constructor(pattern, callback) {
      replacement = { pattern, callback };
    }
    apply() {}
  }
  const compiler = {
    options: { module: { rules } },
    webpack: { NormalModuleReplacementPlugin, WebpackError: Error },
    hooks: { thisCompilation: { tap: (_, callback) => { onCompilation = callback; } } },
  };
  new AppDirectoryPlugin({ projectDir, isClient: target === 'client' }).apply(compiler);

  // Mirrors NormalModuleReplacementPlugin: before resolving, then after.
  const resolve = (importer, request, file) => {
    const data = { request, context: path.dirname(appFile(importer)) };
    const { pattern, callback } = replacement;
    if (pattern.test(data.request)) callback(data);
    const query = data.request.includes('?') ? data.request.slice(data.request.indexOf('?')) : '';
    const createData = { resource: resolved(file) + query };
    if (pattern.test(createData.resource)) callback({ ...data, createData });
    return createData.resource;
  };

  const compile = imports => {
    const modules = new Map();
    for (const { importer, request, file } of imports) {
      const resource = resolve(importer, request, file);
      const origin = importer && { resource: resolved(appFile(importer)) };
      const mod = modules.get(resource) || { resource, origins: [] };
      mod.origins.push(origin);
      modules.set(resource, mod);
    }
    const warnings = [];
    onCompilation({
      hooks: { finishModules: { tap: (_, callback) => callback([...modules.values()]) } },
      moduleGraph: {
        getIncomingConnections: mod => mod.origins.map(originModule => ({ originModule })),
      },
      warnings,
    });
    return {
      resources: [...modules.keys()],
      warnings: warnings.map(warning => warning.message),
    };
  };

  return { compiler, compile };
}

for (const target of ['client', 'server']) {
  const excluded = target === 'client' ? 'server' : 'client';
  const message = (file, importer) =>
    `Meteor excluded ${excluded}-only file ${file} from the ${target} bundle (imported by ${importer}).`;
  const shared = 'imports/helpers/shared.js';

  test(`${target} builds keep allowed imports`, () => {
    const { compile } = createCompiler(target);
    const imports = [
      ['./main.js', `imports/${target}/main.js`],
      ['../api/links.js', 'imports/api/links.js'],
      [`../api/${excluded}-shared/data.js`, `imports/api/${excluded}-shared/data.js`],
      [`pkg/${excluded}/index.js`, `node_modules/pkg/${excluded}/index.js`],
      [`../../../sibling/${excluded}/index.js`, `../sibling/${excluded}/index.js`],
    ].map(([request, file]) => ({ importer: shared, request, file: appFile(file) }));

    const { resources, warnings } = compile(imports);
    assert.deepEqual(resources, imports.map(({ file }) => resolved(file)));
    assert.deepEqual(warnings, []);
  });

  test(`${target} builds replace ${excluded}/ files however they are imported`, () => {
    const { compile } = createCompiler(target);
    const outside = path.resolve(projectDir, '../outside/billing/keys.js');
    const { resources, warnings } = compile([
      { importer: shared, request: `../api/${excluded}/marker`, file: appFile(`imports/api/${excluded}/marker.js`) },
      { importer: shared, request: `../api/${excluded}/data.json?raw`, file: appFile(`imports/api/${excluded}/data.json`) },
      { importer: shared, request: `@alias/${excluded}/b`, file: appFile(`lib/${excluded}/b.js`) },
      { importer: shared, request: `../../${excluded}/billing/keys`, file: outside },
    ]);

    assert.ok(resources.every(resource => resource.startsWith('data:text/javascript;')));
    assert.deepEqual(warnings, [
      message(`imports/api/${excluded}/marker.js`, shared),
      message(`imports/api/${excluded}/data.json`, shared),
      message(`lib/${excluded}/b.js`, shared),
      message(`${excluded}/billing/keys.js`, shared),
    ]);
  });

  test(`${target} builds keep the app's rules away from excluded files`, () => {
    const appRules = [{ test: /\.less$/, loader: 'less-loader', type: 'css/auto' }];
    const { compiler } = createCompiler(target, appRules);
    const [{ oneOf: [byPath, byQuery, fallback] }] = compiler.options.module.rules;
    const [pattern, isExcluded] = byPath.resource.and;
    const matches = file => pattern.test(file) && isExcluded(file);

    assert.equal(matches(appFile(`imports/ui/${excluded}/style.less`)), true);
    assert.equal(matches(appFile(`imports/ui/${target}/style.less`)), false);
    assert.equal(byQuery.resourceQuery.test('?raw&meteor-app-excluded=imports'), true);
    for (const rule of [byPath, byQuery]) {
      assert.deepEqual(Object.keys(rule).sort(), [rule === byPath ? 'resource' : 'resourceQuery', 'type'].sort());
      assert.equal(rule.type, 'javascript/auto');
    }
    assert.equal(fallback.rules, appRules);
  });

  test(`${target} builds warn once per excluded file and importer until corrected`, () => {
    const { compile } = createCompiler(target);
    const file = appFile(`imports/api/${excluded}/data.js`);
    const label = `imports/api/${excluded}/data.js`;
    const other = 'imports/other.js';
    const from = importer => ({
      importer,
      request: `./${path.relative(path.dirname(appFile(importer)), file).split(path.sep).join('/')}`,
      file,
    });

    assert.deepEqual(compile([from(shared), from(shared)]).warnings, [message(label, shared)]);
    assert.deepEqual(compile([from(shared)]).warnings, []);
    assert.deepEqual(compile([from(shared), from(other)]).warnings, [message(label, other)]);
    assert.deepEqual(compile([]).warnings, []);
    assert.deepEqual(compile([from(shared)]).warnings, [message(label, shared)]);
  });
}

test('client builds exclude the top-level private directory', () => {
  const { compile } = createCompiler('client');
  const { warnings } = compile([
    { importer: 'imports/config.js', request: '/private/settings.json', file: appFile('private/settings.json') },
    { importer: 'imports/config.js', request: './private/data.json', file: appFile('imports/private/data.json') },
  ]);
  assert.deepEqual(warnings, [
    'Meteor excluded server-only file private/settings.json from the client bundle (imported by imports/config.js).',
  ]);
});

test('warnings name the file behind a context module or an entry point', () => {
  let onCompilation;
  new AppDirectoryPlugin({ projectDir, isClient: true }).apply({
    options: { module: { rules: [] } },
    webpack: { NormalModuleReplacementPlugin: class { apply() {} }, WebpackError: Error },
    hooks: { thisCompilation: { tap: (_, callback) => { onCompilation = callback; } } },
  });

  const stub = file => ({ resource: `data:text/javascript;meteor-excluded=${encodeURIComponent(file)},` });
  const importer = { resource: resolved(appFile('imports/pages.js')) };
  const context = { resource: undefined, readableIdentifier: () => './imports/pages|lazy' };
  const page = stub('imports/pages/server/admin.js');
  const entry = stub('imports/server/tests.js');
  const origins = new Map([[page, [context]], [context, [importer]], [entry, [null]]]);
  const warnings = [];
  onCompilation({
    hooks: { finishModules: { tap: (_, callback) => callback([page, entry]) } },
    moduleGraph: {
      getIncomingConnections: mod => (origins.get(mod) || []).map(originModule => ({ originModule })),
    },
    warnings,
  });

  assert.deepEqual(warnings.map(warning => warning.message), [
    'Meteor excluded server-only file imports/pages/server/admin.js from the client bundle (imported by imports/pages.js).',
    'Meteor excluded server-only file imports/server/tests.js from the client bundle (imported by an entry point).',
  ]);
});

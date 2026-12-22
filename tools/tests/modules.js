var selftest = require('../tool-testing/selftest.js');
var Sandbox = selftest.Sandbox;
import { getUrl } from '../utils/http-helpers.js';

var MONGO_LISTENING = {
  stdout: ' [initandlisten] waiting for connections on port',
};

selftest.define('modules - retry scanner input after a compiler failure', async function () {
  const assert = require('node:assert/strict');
  const files = require('../fs/files');
  const { sha1 } = require('../fs/watch');
  const ImportScanner = require('../isobuild/import-scanner').default;
  const acorn = require('@meteorjs/reify/lib/parsers/acorn');
  const sourceRoot = files.mkdtemp('module-retry');
  const cacheDir = files.pathJoin(sourceRoot, 'cache');
  const bundleArch = 'web.browser';
  const data = Buffer.from('require("./dependency.js");');
  const name = 'retry' + sha1(sourceRoot);
  files.writeFile(files.pathJoin(sourceRoot, 'dependency.js'), `export const ${name} = 42;`);
  async function scan() {
    const scanner = new ImportScanner({ sourceRoot, cacheDir, bundleArch, extensions: ['.js'] });
    await scanner.addInputFiles([{ type: 'js', sourcePath: 'main.js', data, hash: sha1(data) }]);
    await scanner.scanImports();
    return scanner.getOutputFiles().find(file => file.absModuleId === '/dependency.js');
  }

  const fault = Object.assign(new Error('scanner read failed'), { code: 'EIO' });
  const previous = acorn.options.onToken;
  try {
    acorn.options.onToken = token => {
      if (token.value === name) throw fault;
    };
    await assert.rejects(scan, error => error === fault);
    assert.deepEqual(files.readdir(files.pathJoin(cacheDir, bundleArch)), []);
  } finally {
    if (previous === undefined) delete acorn.options.onToken;
    else acorn.options.onToken = previous;
  }
  const recovered = await scan();
  assert.ok(recovered.dataString.includes('module.export('));
  assert.ok(recovered.dataString.includes(name));
});

selftest.define('modules - scan relative imports of an external npm dependency', async function () {
  const assert = require('node:assert/strict');
  const files = require('../fs/files');
  const { sha1 } = require('../fs/watch');
  const ImportScanner = require('../isobuild/import-scanner').default;
  const scanner = new ImportScanner({
    sourceRoot: files.mkdtemp('module-imports'),
    bundleArch: 'web.browser',
    nodeModulesPaths: [files.pathJoin(files.getDevBundle(), 'lib', 'node_modules')],
    extensions: ['.js', '.json'],
  });
  const data = Buffer.from('require("@meteorjs/reify/lib/runtime");');
  await scanner.addInputFiles([{ type: 'js', sourcePath: 'main.js', data, hash: sha1(data) }]);
  await scanner.scanImports();

  const ids = scanner.getOutputFiles().map(file => file.absModuleId);
  for (const name of ['index.js', 'utils.js']) {
    const id = `/node_modules/@meteorjs/reify/lib/runtime/${name}`;
    assert.ok(ids.includes(id), `Missing browser module ${id}`);
  }
});

async function startRun(sandbox) {
  var run = sandbox.run();
  await run.match('myapp');
  await run.match('proxy');
  await run.tellMongo(MONGO_LISTENING);
  run.waitSecs(20);
  await run.match('MongoDB');
  return run;
}

selftest.define('modules - keep server imports live across module.useNode', async function () {
  const s = new Sandbox({ fakeMongo: true });
  await s.init();
  await s.createApp('myapp', 'package-tests', { dontPrepareApp: true });
  s.cd('myapp');
  s.write('.meteor/packages', 'meteor-base\nmodules\necmascript\n');
  const pkg = JSON.parse(s.read('package.json'));
  pkg.dependencies['live-counter'] = '1.0.0';
  s.write('package.json', JSON.stringify(pkg));
  s.mkdir('node_modules/live-counter');
  // Without "type": "module", Meteor leaves this file to Node's Reify hook.
  s.write('node_modules/live-counter/package.json', JSON.stringify({
    name: 'live-counter', version: '1.0.0', main: 'index.js',
  }));
  s.write('node_modules/live-counter/index.js', `
    global.counterLoads = (global.counterLoads || 0) + 1;
    export let value = 7;
    export function bump() { value++; }
  `);
  s.write('node_modules/live-counter/renamed.js', `
    export { value as current, bump } from './index.js';
  `);
  s.write('node_modules/live-counter/all.js', `
    export * from './renamed.js';
  `);
  s.write('node_modules/live-counter/plain.js', `
    Object.defineProperty(exports, 'lazy', {
      enumerable: true,
      get() { throw new Error('unexpected getter read'); }
    });
  `);
  s.write('node_modules/live-counter/broken.js', `
    global.failedLoads = (global.failedLoads || 0) + 1;
    throw global.loadError;
  `);
  s.mkdir('server');
  s.write('server/main.js', `
    import { value, bump } from 'live-counter';
    import * as counter from 'live-counter';
    import { current } from 'live-counter/renamed.js';
    import * as all from 'live-counter/all.js';
    const assert = require('assert');
    const direct = require('live-counter');
    const read = () => [direct.value, value, counter.value, current, all.current];
    assert.strictEqual(direct.bump, bump);
    assert.strictEqual(bump, all.bump);
    assert.deepStrictEqual(read(), [7, 7, 7, 7, 7]);
    bump();
    assert.deepStrictEqual(read(), [8, 8, 8, 8, 8]);
    await Promise.resolve();
    all.bump();
    assert.deepStrictEqual(read(), [9, 9, 9, 9, 9]);
    assert.strictEqual(global.counterLoads, 1);
    const plain = require('live-counter/plain.js');
    assert.strictEqual(plain, require('live-counter/plain.js'));
    global.loadError = new Error('failed to load counter');
    assert.throws(() => require('live-counter/broken.js'), e => e === global.loadError);
    assert.strictEqual(global.failedLoads, 1);
    console.log('live counter verified');
    process.exit(0);
  `);

  const run = s.run('--once', '--raw-logs');
  await run.tellMongo(MONGO_LISTENING);
  run.waitSecs(60);
  await run.match('live counter verified');
  await run.expectExit(0);
});

selftest.define('modules - test legacy app', async function() {
  // Enable legacy transpiler for testing as babel compiler is used.
  const currentMeteorModern = process.env.METEOR_MODERN;
  process.env.METEOR_MODERN = '{ "transpiler": false }';

  const s = new Sandbox();
  await s.init();

  // Make sure we use the right "env" section of .babelrc.
  s.set('NODE_ENV', 'development');

  // For meteortesting:mocha to work we must set test browser driver
  // See https://github.com/meteortesting/meteor-mocha
  s.set('TEST_BROWSER_DRIVER', 'puppeteer');

  await s.createApp('modules-test-app', 'modules');
  await s.cd('modules-test-app', async function() {
    const run = s.run(
      'test',
      '--once',
      '--full-app',
      '--driver-package',
      // Not running with the --full-app option here, in order to exercise
      // the normal `meteor test` behavior.
      "meteortesting:mocha"
    );

    run.waitSecs(60);
    await run.match('App running at');
    await run.match('SERVER FAILURES: 0');
    await run.match('CLIENT FAILURES: 0');
    await run.expectExit(0);
  });

  process.env.METEOR_MODERN = currentMeteorModern;
});

selftest.define('modules - test modern app', async function() {
  const s = new Sandbox();
  await s.init();

  // Make sure we use the right "env" section of .babelrc.
  s.set('NODE_ENV', 'development');

  // For meteortesting:mocha to work we must set test browser driver
  // See https://github.com/meteortesting/meteor-mocha
  s.set('TEST_BROWSER_DRIVER', 'puppeteer');

  await s.createApp('modules-modern-test-app', 'modules-modern');
  await s.cd('modules-modern-test-app', async function() {
    const run = s.run(
        'test',
        '--once',
        '--full-app',
        '--driver-package',
        // Not running with the --full-app option here, in order to exercise
        // the normal `meteor test` behavior.
        "meteortesting:mocha"
    );

    run.waitSecs(60);
    await run.match('App running at');
    await run.match('SERVER FAILURES: 0');
    await run.match('CLIENT FAILURES: 0');
    await run.expectExit(0);
  });
});

selftest.define('modules - unimported lazy files', async function() {
  const s = new Sandbox();
  await s.init();

  await s.createApp('myapp', 'app-with-unimported-lazy-file');
  await s.cd('myapp', async function() {
    const run = s.run('--once');
    run.waitSecs(30);
    await run.expectExit(1);
    run.forbid("This file shouldn't be loaded");
  });
});

// Checks that `import X from 'meteor/package'` will import (and re-export) the
// mainModule if one exists, otherwise will simply export Package['package'].
// Overlaps with compiler-plugin.js's "install-packages.js" code.
selftest.define('modules - import chain for packages', async () => {
  // Enable legacy transpiler for testing as babel compiler is used.
  const currentMeteorModern = process.env.METEOR_MODERN;
  process.env.METEOR_MODERN = '{ "webArchOnly": false }';

  const s = new Sandbox({ fakeMongo: true });
  await s.init();

  await s.createApp('myapp', 'package-tests');
  s.cd('myapp');

  s.write(
    '.meteor/packages',
    ['meteor-base', 'modules', 'with-add-files', 'with-main-module', ''].join(
      '\n'
    )
  );

  s.write(
    'main.js',
    [
      "var packageNameA = require('meteor/with-add-files').name;",
      "var packageNameB = require('meteor/with-main-module').name;",
      '',
      "console.log('with-add-files: ' + packageNameA);",
      "console.log('with-main-module: ' + packageNameB);",
      '',
    ].join('\n')
  );

  const run = await startRun(s);

  run.waitSecs(30);

  // On the server, we just check that importing *works*, not *how* it works
  await run.match('with-add-files: with-add-files');
  await run.match('with-main-module: with-main-module');

  // On the client, we just check that install() is called correctly
  await checkModernAndLegacyUrls('/packages/modules.js', body => {
    selftest.expectTrue(body.includes('\ninstall("with-add-files");'));
    selftest.expectTrue(
      body.includes(
        '\ninstall("with-main-module", ' +
          '"meteor/with-main-module/with-main-module.js");'
      )
    );
  });

  await run.stop();

  process.env.METEOR_MODERN = currentMeteorModern;
});

async function checkModernAndLegacyUrls(path, test) {
  if (!path.startsWith('/')) {
    path = '/' + path;
  }
  test(await getUrl('http://localhost:3000' + path));
  test(await getUrl('http://localhost:3000/__browser.legacy' + path));
}

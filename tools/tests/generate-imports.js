const selftest = require('../tool-testing/selftest.js');

const MAIN = '// default entry\n';
const CUSTOM = '// custom entry\n';

// Each case generates a different scaffold so the import line identifies it.
const CASES = [
  {
    name: 'default imports into the server main module',
    scaffold: 'items',
    args: [],
    main: "import '/imports/api/items';\n" + MAIN,
    custom: CUSTOM,
  },
  {
    name: '--serverImportFile takes priority over the main module',
    scaffold: 'tasks',
    args: ['--serverImportFile', 'server/custom.js'],
    main: MAIN,
    custom: "import '/imports/api/tasks';\n" + CUSTOM,
  },
  {
    name: '--importIntoServerMain false with --serverImportFile',
    scaffold: 'notes',
    args: ['--importIntoServerMain', 'false', '--serverImportFile', 'server/custom.js'],
    main: MAIN,
    custom: "import '/imports/api/notes';\n" + CUSTOM,
  },
  {
    name: '--importIntoServerMain false alone adds no import',
    scaffold: 'posts',
    args: ['--importIntoServerMain=false'],
    main: MAIN,
    custom: CUSTOM,
  },
];

selftest.define('generate - server import destination', async function () {
  const sandbox = new selftest.Sandbox();
  await sandbox.init();
  await sandbox.createApp('generated-app', 'standard-app');
  await sandbox.cd('generated-app', async () => {
    sandbox.mkdir('server');
    for (const c of CASES) {
      sandbox.write('server/main.js', MAIN);
      sandbox.write('server/custom.js', CUSTOM);
      const run = sandbox.run('generate', c.scaffold, ...c.args);
      run.waitSecs(30);
      await run.expectExit(0);
      selftest.expectTrue(!!sandbox.read(`imports/api/${c.scaffold}/index.js`));
      await selftest.expectEqual(sandbox.read('server/main.js'), c.main);
      await selftest.expectEqual(sandbox.read('server/custom.js'), c.custom);
    }
  });
});

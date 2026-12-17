import execa from 'execa';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import {
  cleanupTempDir,
  getFreePort,
  killMeteorProcess,
  runMeteorCommand,
  waitForMeteorOutput,
} from '../helpers';
import { legacyUserAgent } from '../legacy-helpers';

const source = path.resolve(__dirname, '../../../npm-packages/meteor-node-stubs');
const stubs = 'node_modules/meteor-node-stubs';

// Compare paths as well as versions so a second, nested copy cannot go unnoticed.
function bundledVersions(packages, prefix = '') {
  return Object.fromEntries(
    Object.entries(packages)
      .filter(([id, pkg]) => id.startsWith(prefix) && pkg.inBundle)
      .map(([id, pkg]) => [id.slice(prefix.length), pkg.version])
  );
}

async function packStubs(tempDir) {
  const args = ['pack', '--ignore-scripts', '--json', '--pack-destination', tempDir];
  if (process.env.METEOR_NODE_STUBS_FROM_REGISTRY === '1') {
    const { version } = await fs.readJson(path.join(source, 'package.json'));
    const spec = `meteor-node-stubs@${version}`;
    const registry = ['--registry=https://registry.npmjs.org/', '--prefer-online'];
    const { stdout: integrity } = await execa('npm', ['view', spec, 'dist.integrity', ...registry]);
    const { stdout } = await execa('npm', [...args, spec, ...registry]);
    const [archive] = JSON.parse(stdout);
    expect(archive.integrity).toBe(integrity);
    console.log(`Downloaded ${spec} from the public npm registry`);
    return archive;
  }

  // Never reuse a developer's installed dependencies or generated entry points.
  const cwd = path.join(tempDir, 'package');
  await fs.copy(source, cwd, {
    filter: file => !['node_modules', 'deps'].includes(path.basename(file)),
  });
  await execa('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd });
  await execa('npm', ['run', 'prepare'], { cwd });
  const { stdout } = await execa('npm', args, { cwd });
  const [archive] = JSON.parse(stdout);
  return archive;
}

async function installStubs(tempDir, appDir) {
  const archive = await packStubs(tempDir);
  const map = await fs.readJson(path.join(source, 'map.json'));
  expect(archive.files.map(file => file.path)).toEqual(
    expect.arrayContaining(Object.keys(map).map(id => `deps/${id}.js`))
  );

  // Use the fixture's normal dependencies, replacing the registry range before installation.
  const manifest = path.join(appDir, 'package.json');
  const app = await fs.readJson(manifest);
  app.dependencies['meteor-node-stubs'] = `file:../${archive.filename}`;
  await fs.writeJson(manifest, app);
  await execa('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: appDir });

  const locked = await fs.readJson(path.join(source, 'package-lock.json'));
  const installed = await fs.readJson(path.join(appDir, 'package-lock.json'));
  const bundled = bundledVersions(installed.packages, stubs + '/');
  expect(installed.packages[stubs].integrity).toBe(archive.integrity);
  expect(bundled).toEqual(bundledVersions(locked.packages));
  console.log(`Installed ${archive.filename} (${archive.integrity}) with ${Object.keys(bundled).length} bundled packages`);
}

describe('Regressions / meteor-node-stubs /', () => {
  let tempDir;
  let meteorProcess;
  let port;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'meteortest-stubs-'));
    const appDir = path.join(tempDir, 'app');
    await fs.copy(path.join(__dirname, '../apps/source-maps'), appDir, {
      filter: file => !['node_modules', 'local', 'package-lock.json'].includes(path.basename(file)),
    });
    await installStubs(tempDir, appDir);

    // Follow the browser's actual URL import. An app-level qs can have a different version.
    // url.format does not enable allowEmptyArrays. Exercise that option separately (#15096).
    await fs.writeFile(path.join(appDir, 'client/main.ts'), `
      const url = require('url');
      const formatted = url.format({ pathname: '/docs', query: { topic: ['a b', 'c'] } });
      const urlModule = module.childrenById[require.resolve('url')];
      const qs = urlModule.childrenById[urlModule.resolve('qs')];
      globalThis.stubsResult = {
        modern: Meteor.isModern,
        urlId: urlModule.id,
        qsId: qs.id,
        formatted,
        parsed: url.parse(formatted, true).query,
        encoded: qs.exports.stringify({ 'cost & total': [] }, { allowEmptyArrays: true }),
      };
    `);

    port = await getFreePort();
    const run = await runMeteorCommand('run', ['--port', `127.0.0.1:${port}`], appDir, {
      captureOutput: true,
      env: { MONGO_URL: 'mongodb://127.0.0.1:27017/unused' },
    });
    meteorProcess = run.meteorProcess;
    await waitForMeteorOutput(run.outputLines, '=> App running at', { meteorProcess });
  });

  afterAll(async () => {
    await killMeteorProcess(meteorProcess);
    await cleanupTempDir(tempDir);
  });

  test.each([
    ['modern', true, {}],
    ['legacy', false, { userAgent: legacyUserAgent }],
  ])('uses the packed URL stub and encodes empty array keys in the %s client', async (_, modern, options) => {
    const page = await browser.newPage(options);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.goto(`http://127.0.0.1:${port}/`);
      expect(errors).toEqual([]);
      await page.waitForFunction(() => globalThis.stubsResult);
      expect(await page.evaluate(() => globalThis.stubsResult)).toEqual({
        modern,
        urlId: expect.stringContaining(`/${stubs}/node_modules/url/`),
        qsId: expect.stringContaining(`/${stubs}/node_modules/qs/`),
        formatted: '/docs?topic=a%20b&topic=c',
        parsed: { topic: ['a b', 'c'] },
        encoded: 'cost%20%26%20total[]',
      });
    } finally {
      await page.close();
    }
  });
});

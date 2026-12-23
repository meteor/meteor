import path from 'path';
import fs from 'fs-extra';
import { buildMeteorApp, cleanupTempDir, readProgramJavaScript, setupMeteorApp } from '../helpers';
import { linkLocalRspack } from '../test-helpers';

describe('Regressions / Rspack loader cache /', () => {
  let appDir;

  afterEach(async () => {
    if (appDir) await cleanupTempDir(appDir);
  });

  test('a warm production build picks up a transitive loader dependency change', async () => {
    ({ tempDir: appDir } = await setupMeteorApp('legacy'));
    await linkLocalRspack(appDir);

    await fs.writeFile(path.join(appDir, 'rspack.config.override.js'), `
      module.exports = {
        plugins: [compiler => {
          compiler.hooks.afterEnvironment.tap('VerifyLoaderCache', () => {
            require('node:assert/strict').equal(compiler.options.experiments.newCache.loader, true,
              'expected the new loader cache to be enabled by default');
          });
        }],
        module: { rules: [{
          test: /modern\\.ts$/,
          use: [{ loader: require('path').join(__dirname, 'message-loader.cjs'), cache: true }],
        }] },
      };
    `);
    await fs.writeFile(path.join(appDir, 'message-loader.cjs'), `
      module.exports = function (source) {
        this.addBuildDependency(require.resolve('./message.cjs'));
        return source.replace('architecture-modern-entry', require('./message.cjs'));
      };
    `);
    await fs.writeFile(path.join(appDir, 'message.cjs'), "module.exports = require('./value.cjs');\n");
    const valueFile = path.join(appDir, 'value.cjs');

    for (const value of ['loader-message-original', 'loader-message-revised']) {
      await fs.writeFile(valueFile, `module.exports = ${JSON.stringify(value)};\n`);
      const { buildOutputDir } = await buildMeteorApp(appDir, { commandOptions: ['--directory'] });
      try {
        const source = await readProgramJavaScript(buildOutputDir, 'web.browser');
        expect([...new Set(source.match(/loader-message-(?:original|revised)/g))]).toEqual([value]);
        expect(await fs.pathExists(path.join(appDir, 'node_modules/.cache/rspack'))).toBe(true);
      } finally {
        await cleanupTempDir(buildOutputDir);
      }
    }
  }, 600000);
});

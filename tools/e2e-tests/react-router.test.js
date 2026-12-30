import { waitForMeteorOutput } from "./helpers";
import { testMeteorRspackBundler } from './test-helpers';
import {
  assertBodyStyles,
  assertConsoleEval,
  assertMeteorStylesheetOwnership,
  assertMetaTags,
} from "./assertions";
import fs from 'fs-extra';
import path from 'path';

const NATIVE_FALSE_POSITIVE_MARKER =
  'RSPACK_NATIVE_FALSE_POSITIVE_BUNDLED';
const RSPACK_LESS_MARKER = '--rspack-owned-nested-less';
const SHARED_MARKERS = [
  'METEOR_SHARED_CLIENT_FILE_MARKER',
  'METEOR_SHARED_SERVER_FILE_MARKER',
];
const CLIENT_MARKERS = [
  ...SHARED_MARKERS,
  'METEOR_CLIENT_DIRECTORY_MARKER',
  'METEOR_CLIENT_GUARD_MARKER',
  'METEOR_CLIENT_LAZY_MARKER',
];
const SERVER_MARKERS = [
  ...SHARED_MARKERS,
  'METEOR_SERVER_DIRECTORY_MARKER',
  'METEOR_SERVER_GUARD_MARKER',
  NATIVE_FALSE_POSITIVE_MARKER,
];
const ALL_MARKERS = new Set([...CLIENT_MARKERS, ...SERVER_MARKERS]);

describe('R.Router App Bundling /', () => {
  describe('Meteor+Rspack Bundler /', testMeteorRspackBundler({
    appName: 'react-router',
    forceLocalRspack: true,
    port: 3142,
    filePaths: { 
      client: 'client/main.jsx', 
      server: 'server/main.js',
      test: 'tests/main.app-test.js',
    },
    testFullApp: true,
    runBuiltBundle: true,
    checkBundleFilePaths: [
      'programs/web.browser/app/1x1.png',
      'programs/web.browser/app/images/1x1.png',
      'programs/web.browser/app/docs/text.md',
      'programs/web.browser.legacy/app/1x1.png',
      'programs/web.browser.legacy/app/images/1x1.png',
      'programs/web.browser.legacy/app/docs/text.md',
    ],
    beforeAllBehavior: async () => {
      process.env.METEOR_PACKAGE_DIRS = './my-packages';
    },
    afterAllBehavior: async () => {
      process.env.METEOR_PACKAGE_DIRS = '';
    },
    customAssertions: {
      afterInit: async ({ result }) => {
        await waitForMeteorOutput(result.outputLines, /.*babel-plugin-react-compiler.*/);
        for (const [excluded, target] of [['server', 'client'], ['client', 'server']]) {
          await waitForMeteorOutput(
            result.outputLines,
            `Meteor excluded ${excluded}-only file imports/api/${excluded}/marker.js ` +
              `from the ${target} bundle (imported by imports/helpers/alias.js).`,
            { timeout: 10000 }
          );
        }
        // The extensionless imports of the adjacent .js files must stay quiet.
        expect(result.outputLines.join('\n')).not.toMatch(
          /Meteor excluded .*imports\/api\/(?:client\/|server\/)?(?:client|server)\.js /
        );
      },
      afterRun: async ({ result, port, tempDir }) => {
        await waitForReactEnvs(result.outputLines, { isTsxEnabled: true });
        // Do not assert babel.config.js output is absent on the second run:
        // rspack persistent-cache reuse across separate `meteor run`
        // invocations is not deterministic in CI, so a negated wait here can
        // hang for the full test timeout. See afterInit for the positive check.
        await assert404Page(port);
        // Less styles support
        await assertBodyStyles({
          'white-space': 'break-spaces',
        });
        await assertNestedRspackLessOwnership(tempDir);
        // Meteor modules config
        await assertBodyStyles({
          'align-content': 'center',
        });
        // Custom html rspack plugin options
        await assertMetaTags({
          'theme-color': '#4285f4',
        });
        // default-package loading
        await waitForMeteorOutput(result.outputLines, /.*default-package loaded.*/);
        // custom-package loading
        await waitForMeteorOutput(result.outputLines, /.*custom-package loaded.*/);
        // resolve.extensions loading
        await waitForMeteorOutput(result.outputLines, /.*first\.jsx loaded.*/);
        await waitForMeteorOutput(result.outputLines, /.*bcrypt runtime hash \$2.*/);
        await waitForMeteorOutput(
          result.outputLines,
          new RegExp(NATIVE_FALSE_POSITIVE_MARKER)
        );
        // Check custom plugin gets loaded from rspack.config.override.js file
        await waitForMeteorOutput(result.outputLines, /.*CustomConsoleLogPlugin.*/);
        // User-level devServer.onListening composes with meteor-rspack's
        // default: the default emits the HMR server URL, and the user's
        // hook emits its own marker. Both must appear.
        await waitForMeteorOutput(result.outputLines, /.*Started Rspack HMR server at.*/);
        await waitForMeteorOutput(result.outputLines, /.*\[user-onListening\] fired from rspack\.config\.js.*/);
      },
      afterRunRebuildClient: async ({ allConsoleLogs }) => {
        // Check for HMR output as enabled by default
        await waitForMeteorOutput(allConsoleLogs, /.*HMR.*Updated modules:.*/);
      },
      afterRunProduction: async ({ result, port, tempDir }) => {
        await waitForReactEnvs(result.outputLines, { isTsxEnabled: true });
        // Both entries load @helper/alias. Only the directory markers are target-specific.
        const output = path.join(tempDir, '_build', 'main-prod');
        const client = await fs.readFile(path.join(output, 'client-rspack.js'), 'utf8');
        const server = await fs.readFile(path.join(output, 'server-rspack.js'), 'utf8');
        for (const marker of SHARED_MARKERS) {
          expect(client).toContain(marker);
          expect(server).toContain(marker);
        }
        expect(client).toContain('METEOR_CLIENT_DIRECTORY_MARKER');
        expect(client).not.toContain('METEOR_SERVER_DIRECTORY_MARKER');
        expect(server).toContain('METEOR_SERVER_DIRECTORY_MARKER');
        expect(server).not.toContain('METEOR_CLIENT_DIRECTORY_MARKER');

        await waitForMeteorOutput(result.outputLines, /.*bcrypt runtime hash \$2.*/);
        await waitForMeteorOutput(
          result.outputLines,
          new RegExp(NATIVE_FALSE_POSITIVE_MARKER)
        );
        await waitForMeteorOutput(result.outputLines, /.*babel-plugin-react-compiler.*/);
        await assert404Page(port, { isProductionMode: true });
        // Less styles support
        await assertBodyStyles({
          'white-space': 'break-spaces',
        });
        await assertNestedRspackLessOwnership(tempDir);
        // Meteor modules config
        await assertBodyStyles({
          'align-content': 'center',
        });
        // Custom html rspack plugin options
        await assertMetaTags({
          'theme-color': '#4285f4',
        });
      },
      afterRunProductionRebuildClient: async ({ allConsoleLogs }) => {
        // Check for HMR to not be enabled in production-like mode
        await waitForMeteorOutput(allConsoleLogs, /.*HMR.*Updated modules:*/, { negate: true });
      },
      afterTest: async ({ result }) => {
        await waitForReactEnvs(result.outputLines);
        await waitForMeteorOutput(result.outputLines, /.*bcrypt runtime hash \$2.*/);
        await waitForMeteorOutput(
          result.outputLines,
          new RegExp(NATIVE_FALSE_POSITIVE_MARKER)
        );
        // Check custom plugin gets loaded from rspack.config.override.js file
        await waitForMeteorOutput(result.outputLines, /.*CustomConsoleLogPlugin.*/);
      },
      afterTestOnce: async ({ result }) => {
        await waitForReactEnvs(result.outputLines);
        await waitForMeteorOutput(result.outputLines, /.*bcrypt runtime hash \$2.*/);
        await waitForMeteorOutput(
          result.outputLines,
          new RegExp(NATIVE_FALSE_POSITIVE_MARKER)
        );
      },
      afterBuild: async ({ buildOutputDir, result }) => {
        await waitForReactEnvs(result.outputLines, { isTsxEnabled: true });
        const programs = path.join(buildOutputDir, 'bundle', 'programs');
        for (const arch of ['web.browser', 'web.browser.legacy', 'server']) {
          const markers = await collectProgramMarkers(path.join(programs, arch), arch);
          const expected = arch === 'server' ? SERVER_MARKERS : CLIENT_MARKERS;
          expect({ arch, markers }).toEqual({ arch, markers: new Set(expected) });
        }
        // This build can reuse the earlier production compilation. Babel config
        // execution is checked during initialization and the first production run.
        // Check custom plugin gets loaded from rspack.config.override.js file
        await waitForMeteorOutput(result.outputLines, /.*CustomConsoleLogPlugin.*/);
      },
      afterRunBuiltApp: async ({ port, outputLines }) => {
        await waitForMeteorOutput(
          outputLines,
          /.*bcrypt runtime hash \$2.*/
        );
        await waitForMeteorOutput(
          outputLines,
          new RegExp(NATIVE_FALSE_POSITIVE_MARKER)
        );

        // Routing, Less styles and custom meta tags must survive the build
        await assert404Page(port, { isProductionMode: true });
        await assertBodyStyles({
          'white-space': 'break-spaces',
        });
        await assertMetaTags({
          'theme-color': '#4285f4',
        });
      },
    }
  }));
});

/**
 * Helper function to wait for React environment output from both Rspack Client and Server
 * @param {string[]} outputLines - Array that will be populated with output lines
 * @param {Object} options - Options for waiting
 * @param {number} options.timeout - Maximum time to wait in milliseconds
 * @param {number} options.checkInterval - Interval between checks in milliseconds
 * @returns {Promise<void>} - A promise that resolves when react envs are enabled
 */
export async function waitForReactEnvs(outputLines, options = {}) {
  await waitForMeteorOutput(
    outputLines,
    /.*isReactEnabled:.*true.*/,
    options
  );
  if (options.isTsxEnabled) {
    await waitForMeteorOutput(
      outputLines,
      /.*isTsxEnabled:.*true.*/,
      options
    );
  }
}

/**
 * Helper function to assert that the 404 page is working correctly
 * @param {number} port - Port where the app is running
 * @param {Object} options - Options for the assertion
 * @param {boolean} options.isProductionMode - Whether the app is running in production mode
 * @returns {Promise<void>} - A promise that resolves when the assertion is complete
 */
async function assert404Page(port, options = {}) {
  const { isProductionMode = false } = options;
  const modeText = isProductionMode ? 'in production mode' : '';

  // Test 404 page
  console.log(`Testing 404 page${modeText ? ' ' + modeText : ''}...`);
  await page.goto(`http://localhost:${port}/not-found`);

  // Check for 404 message
  await page.waitForSelector('h1');
  const notFoundText = await page.$eval('h1', el => el.textContent);
  expect(notFoundText).toBe('404 - Page Not Found');

  // Check for additional text
  await page.waitForSelector('p');
  const paragraphText = await page.$eval('p', el => el.textContent);
  expect(paragraphText).toBe('The page you are looking for does not exist.');

  console.log(`✅ 404 page test passed${modeText ? ' ' + modeText : ''}`);
}

// Check the JavaScript shipped by meteor build, including lazy chunks in app/.
async function collectProgramMarkers(directory, arch, markers = new Set()) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (arch === 'server' && entry.name === 'node_modules') continue;
      await collectProgramMarkers(entryPath, arch, markers);
    } else if (entry.isFile() && /\.[cm]?js$/.test(entry.name)) {
      const source = await fs.readFile(entryPath, 'utf8');
      for (const marker of ALL_MARKERS) {
        if (source.includes(marker)) markers.add(marker);
      }
    }
  }

  return markers;
}

async function assertNestedRspackLessOwnership(tempDir) {
  await assertConsoleEval(
    `(() => {
      const styles = getComputedStyle(document.body);
      return styles.getPropertyValue('${RSPACK_LESS_MARKER}').trim();
    })()`,
    'rspack-owned'
  );

  await assertMeteorStylesheetOwnership(tempDir, {
    rspackOwned: [RSPACK_LESS_MARKER],
  });
}

/**
 * This file contains helper functions for testing Meteor applications.
 * It provides reusable test patterns for both the test apps.
 */

import {
  appendFileContent,
  buildMeteorApp,
  cleanupTempDir,
  clearBuildArtifacts,
  createMeteorApp,
  isRetryAttempt,
  killMeteorProcess,
  killProcessByPort,
  killStrayAppProcesses,
  restoreFiles,
  resetPlaywrightPage,
  runBuiltApp,
  runMeteorApp,
  runMeteorCommand,
  runMeteorTests,
  setupMeteorApp,
  snapshotFiles,
  startMongo,
  wait,
  waitForMeteorOutput,
  waitForPlaywrightConsole
} from "./helpers";
import {
  assertBodyStyles,
  assertFileExist,
  assertMeteorApp,
  assertMeteorReactApp,
  assertPathNotExist,
  assertRspackScriptTag
} from "./assertions";
import { withConsoleCapture } from "./console-capture";
import fs from "fs-extra";
import path from "path";
import execa from "execa";
import waitOn from "wait-on";

const isCI = process.env.GITHUB_ACTIONS === "true";
// Install packed local npm-packages/meteor-rspack to test the latest dev version.
// Set NPM_LINK_RSPACK=false to disable.
const npmLinkLocalRspack = process.env.NPM_LINK_RSPACK !== 'false';
if (!npmLinkLocalRspack) {
  console.warn(
    '\x1b[33m⚠ NPM_LINK_RSPACK=false — tests will install @meteorjs/rspack from npm.\n' +
    '  If CI fails, ensure the latest @meteorjs/rspack version has been published.\x1b[0m'
  );
}

const WAIT_ON = isCI ? 2000 : 500;

// The setup beforeAll hooks below do a full `meteor create` + npm install + rspack
// build, which on a loaded CI runner can exceed Jest's per-test testTimeout (240s on
// CI, from jest.config.js). The hook then dies at exactly 240000ms and the test
// bodies never run. Give the setup hooks their own, larger budget; individual test
// bodies keep the tighter testTimeout.
const SETUP_HOOK_TIMEOUT_MS = isCI ? 600_000 : 300_000;

const { linkLocalRspack: _linkLocalRspack } = require('./scripts/link-rspack');

export async function linkLocalRspack(appDir, options = {}) {
  const { forceLocal = false, ...installOptions } = options;
  if (!npmLinkLocalRspack && !forceLocal) return;
  await _linkLocalRspack(appDir, installOptions);
}

export async function setupMeteorRspackApp({
  appName,
  isMonorepo = false,
} = {}) {
  const tempDir = (await setupMeteorApp(appName, { isMonorepo }))?.tempDir;
  const appDir = isMonorepo ? path.join(tempDir, 'app') : tempDir;

  await runMeteorCommand("add", ["rspack"], appDir, {
    checkExitCode: true,
  });

  await linkLocalRspack(appDir);

  return { tempDir, appDir };
}

/**
 * Helper function to set up and run tests for the Meteor Bundler
 * @param {Object} options - Options for the test
 * @param {string} options.appName - Name of the app ('react' or 'typescript')
 * @param {number} options.port - Port to run the app on
 * @param {Function} options.customAssertions - Custom assertions to run after the app is started
 * @param {Function} options.beforeAllBehavior - Additional behavior to run in beforeAll
 * @param {Function} options.afterAllBehavior - Additional behavior to run in afterAll
 * @returns {Function} - Jest test function
 */
export function testMeteorBundler(options) {
  const { appName, port, devServerPort = 18080, customAssertions, beforeAllBehavior, afterAllBehavior, env = {} } = options;
  const devServerPortStr = String(devServerPort);

  return () => {
    let meteorProcess;
    let tempDir;
    let previousRspackDevServerPort;

    beforeAll(async () => {
      // Route this test's rspack dev server to the configured port so it doesn't
      // collide with dev servers bundled inside the app under test.
      previousRspackDevServerPort = process.env.RSPACK_DEVSERVER_PORT;
      process.env.RSPACK_DEVSERVER_PORT = devServerPortStr;

      // Run additional beforeAll behavior
      if (beforeAllBehavior) {
        await beforeAllBehavior({ tempDir, port });
      }

      // Ensure any process on the port is killed
      await killProcessByPort(port);

      // Setup the Meteor app
      tempDir = (await setupMeteorApp(appName))?.tempDir;
      if (!tempDir) {
        throw new Error(`setupMeteorApp("${appName}") did not return an app directory`);
      }

      // Install packed local meteor-rspack so the app picks up the latest dev version
      await linkLocalRspack(tempDir);
    }, SETUP_HOOK_TIMEOUT_MS);

    afterAll(async () => {
      // Clean up the temporary directory
      await cleanupTempDir(tempDir);

      // Run additional afterAll behavior
      if (afterAllBehavior) {
        await afterAllBehavior({ tempDir, port });
      }

      // Restore the previous RSPACK_DEVSERVER_PORT so neighbouring describes aren't affected.
      if (previousRspackDevServerPort === undefined) {
        delete process.env.RSPACK_DEVSERVER_PORT;
      } else {
        process.env.RSPACK_DEVSERVER_PORT = previousRspackDevServerPort;
      }
    });

    beforeEach(async () => {
      // Ensure any process on the port is killed
      await killProcessByPort([port, devServerPortStr]);

      // On retry, purge build caches so the next attempt starts clean.
      if (isRetryAttempt() && tempDir) {
        await clearBuildArtifacts(tempDir);
      }
    });

    afterEach(async () => {
      await resetPlaywrightPage();

      if (meteorProcess) {
        await killMeteorProcess(meteorProcess);
        meteorProcess = null;
      }

      // Safety net: reap anything the test orphaned before the next one runs.
      await killStrayAppProcesses();
    });

    test(`"meteor run" / should start the app`, async () => {
      // Run the Meteor app
      meteorProcess = (await runMeteorApp(tempDir, port, { env: env.meteorRun }))?.meteorProcess;

      // Assert that the Meteor app is running correctly
      await assertMeteorReactApp(port, { title: appName });

      // Run custom assertions if provided
      if (customAssertions) {
        await customAssertions({ tempDir, port, meteorProcess });
      }

      // Kill the meteor process
      await killMeteorProcess(meteorProcess);

      // Ensure any process on the port is killed
      await killProcessByPort(port);
    });
  };
}

/**
 * Helper function to set up and run tests for the Meteor+Rspack Bundler
 * @param {Object} options - Options for the test
 * @param {string} options.appName - Name of the app ('react', 'typescript', etc)
 * @param {number} options.port - Port to run the app on
 * @param {boolean} options.forceLocalRspack - Use the packed adapter candidate on release branches
 * @param {string} options.packageManager - Package manager used while setting up the fixture ("npm", "yarn", or "pnpm")
 * @param {Object} options.filePaths - File paths for the app
 * @param {string} options.filePaths.client - Client file path (e.g., 'client/main.jsx')
 * @param {string} options.filePaths.server - Server file path (e.g., 'server/main.js')
 * @param {string} options.filePaths.test - Test file path (e.g., 'tests/main.js')
 * @param {Object} options.customMessages - Custom messages for console logs
 * @param {string} options.customMessages.devClient - Message for development client
 * @param {string} options.customMessages.devServer - Message for development server
 * @param {string} options.customMessages.prodClient - Message for production client
 * @param {string} options.customMessages.prodServer - Message for production server
 * @param {string} options.customMessages.test - Message for test
 * @param {Function} options.customAssertions - Custom assertions to run after each test
 * @param {boolean} options.verbose - Whether to enable verbose output (default: true)
 * @param {boolean} options.testFullApp - Whether to run tests with the --full-app flag (default: false)
 * @param {boolean} options.testBundleVisualizer - Whether to run tests with bundle-visualizer in production mode (default: false)
 * @param {boolean} options.preserveFixtureSymlinks - Whether to preserve symlinks when copying the fixture
 * @param {boolean} options.mongoWatchdog - Whether to fail fast when local MongoDB does not start
 * @param {string|RegExp|Array<string|RegExp>} options.failOnOutput - Output pattern(s) that should fail startup waits immediately
 * @param {boolean} options.skipClient - Whether to skip client-specific assertions (default: false)
 * @param {boolean} options.skipTestClient - Whether to skip client-side tests (default: false)
 * @param {string[]} options.additionalMutableFilePaths - Extra fixture files
 * changed by custom assertions and restored after each test
 * @param {string[]} options.checkBundleFilePaths - Array of file paths to check for existence in the bundle
 * @param {Function} options.beforeAllBehavior - Additional behavior to run in beforeAll
 * @param {Function} options.afterAllBehavior - Additional behavior to run in afterAll
 * @returns {Function} - Jest test function
 */
export function testMeteorRspackBundler(options) {
  const {
    appName,
    port,
    monorepoAppPath = 'app',
    packageManager = 'npm',
    forceLocalRspack = false,
    // Rspack dev server port. Defaults to 18080 to avoid colliding with dev servers
    // that some skeletons bundle on :8080 (e.g. Angular CLI's webpack-dev-server).
    devServerPort = 18080,
    isMonorepo = false,
    filePaths = {
      client: 'client/main.jsx',
      server: 'server/main.js',
      test: 'tests/main.js',
      testClient: undefined,
      testServer: undefined,
    },
    customMessages = {
      devClient: "Hello from dev client",
      devServer: "Hello from dev server",
      prodClient: "Hello from prod client",
      prodServer: "Hello from prod server",
      test: "Hello from test",
      testClient: "Hello from test client",
      testServer: "Hello from test server",
    },
    customUpdates = {
      devClient: (message) => `if (Meteor.isDevelopment) console.log("${message}");`,
      devServer: (message) => `if (Meteor.isDevelopment) console.log("${message}");`,
      prodClient: (message) => `if (Meteor.isProduction) console.log("${message}");`,
      prodServer: (message) => `if (Meteor.isProduction) console.log("${message}");`,
      test: (message) => `console.log("${message}");`
    },
    customAssertions,
    // Some existing tests may fail if this is not set
    verbose = true,
    // Option to run tests with --full-app flag
    testFullApp = false,
    // Option to test with bundle-visualizer in production mode
    testBundleVisualizer = false,
    preserveFixtureSymlinks = false,
    mongoWatchdog = true,
    failOnOutput,
    // Array of file paths to check for existence in the bundle
    checkBundleFilePaths = [],
    // Whether to boot the built bundle (node main.js) and verify it serves HTTP.
    // Requires MongoDB; uses the dev bundle's mongod, falling back to MONGO_URL.
    testBuiltApp = true,
    // Additional behavior for beforeAll and afterAll
    beforeAllBehavior,
    afterAllBehavior,
    // Build directory (default: '_build')
    buildDir = '_build',
    // Assets context directory (default: 'build-assets')
    assetsContext = 'build-assets',
    // Chunks context directory (default: 'build-chunks')
    chunksContext = 'build-chunks',
    // Rspack config file (default: 'rspack.config.js')
    configFile = 'rspack.config.js',
    // Custom environment variables
    // Per-phase env vars: { meteorRun, meteorRunProduction, meteorTest, meteorTestOnce, meteorBuild }
    env = {},
    // Whether to skip client-specific assertions
    skipClient = false,
    // Whether to skip client-side tests
    skipTestClient = false,
    // Extra fixture files that custom assertions mutate during a test
    additionalMutableFilePaths = [],
    // Skip isDevelopment/isProduction/isRun/isTest/isBuild verbose output checks
    skipEnvCheck = false,
    // URL path where the app is served, for example '/live/'.
    urlPathPrefix = '',
    // Require built-bundle execution, including its MongoDB prerequisite.
    runBuiltBundle = false,
  } = options;
  const devServerPortStr = String(devServerPort);

  return () => {
    let meteorProcess;
    let tempDir;
    let appDir;
    let previousRspackDevServerPort;
    let fileSnapshot;
    const testBuildDir = `${buildDir}/${testFullApp ? 'app-test' : 'test'}`;

    // Paths the rspack bundler generator mutates via appendFileContent. Snapshotted
    // in beforeEach and restored in afterEach so retries see pristine source files.
    const mutatedPaths = [
      filePaths.client,
      filePaths.server,
      filePaths.test,
      filePaths.testClient,
      filePaths.testServer,
      ...additionalMutableFilePaths,
    ].filter(Boolean);

    beforeAll(async () => {
      // Route this test's rspack dev server to the configured port so it doesn't
      // collide with dev servers bundled inside the app under test.
      previousRspackDevServerPort = process.env.RSPACK_DEVSERVER_PORT;
      process.env.RSPACK_DEVSERVER_PORT = devServerPortStr;

      // Run additional beforeAll behavior
      if (beforeAllBehavior) {
        await beforeAllBehavior({ tempDir, port });
      }

      // Ensure any process on the port is killed
      await killProcessByPort([port, devServerPortStr]);

      // Setup the Meteor app
      tempDir = (await setupMeteorApp(appName, { isMonorepo, preserveFixtureSymlinks, packageManager }))?.tempDir;
      if (!tempDir) {
        throw new Error(`setupMeteorApp("${appName}") did not return an app directory`);
      }

      // Wait for a margin
      await wait(WAIT_ON);

      // Run custom assertions if provided
      if (customAssertions.afterCreate) {
        await customAssertions.afterCreate({ tempDir });
      }

      // Add Rspack package
      appDir = isMonorepo ? path.join(tempDir, monorepoAppPath) : tempDir;

      await runMeteorCommand("add", ["rspack"], appDir, {
        checkExitCode: true,
      });

      // Install packed local meteor-rspack so the app picks up the latest dev version
      await linkLocalRspack(appDir, { packageManager, forceLocal: forceLocalRspack });

      // Manual-install fixtures still need their build dependencies when the
      // release lane uses the published package instead of our local tarball.
      const packageJson = await fs.readJson(path.join(appDir, 'package.json'));
      if (!npmLinkLocalRspack && packageJson.meteor?.autoInstallDeps === false) {
        await runMeteorCommand('update', ['--npm'], appDir, {
          checkExitCode: true,
        });
      }

      // Set meteor.modern.verbose to true
      if (verbose) {
        await execa('npm', ['pkg', 'delete', 'meteor.modern'], { cwd: appDir });
        await execa('npm', ['pkg', 'set', 'meteor.modern.verbose=true'], { cwd: appDir });
      }

      // Run the Meteor app to install Rspack
      const result = await runMeteorApp(tempDir, port, {
        waitForOutput: "=> App running at",
        isMonorepo,
        monorepoAppPath,
        mongoWatchdog,
        failOnOutput,
        env: { ...env, ...(env.meteorRun || {}) },
        waitOnPath: urlPathPrefix,
      });
      meteorProcess = result.meteorProcess;

      // Wait for a margin
      await wait(WAIT_ON);

      // Assert that the config files exists
      await assertFileExist(appDir, '.gitignore', { content: buildDir });
      await assertFileExist(appDir, configFile, { content: '@meteorjs/rspack' });

      // Run custom assertions if provided
      if (customAssertions && customAssertions.afterInit) {
        await customAssertions.afterInit({ tempDir, port, meteorProcess, result });
      }

      // Kill the meteor process
      await killMeteorProcess(meteorProcess);

      // Ensure any process on the port is killed
      await killProcessByPort([port, devServerPortStr]);
    }, SETUP_HOOK_TIMEOUT_MS);

    afterAll(async () => {
      // Clean up the temporary directory
      await cleanupTempDir(tempDir);

      // Run additional afterAll behavior
      if (afterAllBehavior) {
        await afterAllBehavior({ tempDir, port });
      }

      // Restore the previous RSPACK_DEVSERVER_PORT so neighbouring describes aren't affected.
      if (previousRspackDevServerPort === undefined) {
        delete process.env.RSPACK_DEVSERVER_PORT;
      } else {
        process.env.RSPACK_DEVSERVER_PORT = previousRspackDevServerPort;
      }
    });

    beforeEach(async () => {
      // Ensure any process on the port is killed
      await killProcessByPort([port, devServerPortStr]);

      // On retry, purge build artifacts so the next attempt recompiles from a
      // clean slate (guards against caches that encode the failed attempt's state).
      if (isRetryAttempt() && appDir) {
        await clearBuildArtifacts(appDir);
      }

      // Capture mutable source files so afterEach can restore them. This makes
      // retries see pristine files even after appendFileContent calls.
      fileSnapshot = tempDir ? await snapshotFiles(tempDir, mutatedPaths) : null;
    });

    afterEach(async () => {
      await resetPlaywrightPage();

      if (meteorProcess) {
        await killMeteorProcess(meteorProcess);
        meteorProcess = null;
      }

      // Safety net: reap anything the test orphaned before the next one runs.
      await killStrayAppProcesses();

      // Restore mutated files regardless of pass/fail: idempotent on green runs,
      // essential on retries.
      if (fileSnapshot) {
        await restoreFiles(fileSnapshot);
        fileSnapshot = null;
      }
    });

    test(`"meteor run" / should run and rebuild the app with Rspack`, async () => {
      // Run the Meteor app and wait for "restarted at" output
      const result = await runMeteorApp(tempDir, port, {
        waitForOutput: "=> App running at",
        isMonorepo,
        monorepoAppPath,
        skipWaitOn: skipClient,
        mongoWatchdog,
        failOnOutput,
        env: { ...env, ...(env.meteorRun || {}) },
        waitOnPath: urlPathPrefix,
      });
      meteorProcess = result.meteorProcess;

      // Wait for a margin
      await wait(WAIT_ON);

      if (!skipClient) {
        await assertFileExist(appDir, `${buildDir}/main-dev/client-entry.js`);
        await assertFileExist(appDir, `${buildDir}/main-dev/client-rspack.js`);
        await assertFileExist(appDir, `${buildDir}/main-dev/client-meteor.js`);
      }
      await assertFileExist(appDir, `${buildDir}/main-dev/server-entry.js`);
      await assertFileExist(appDir, `${buildDir}/main-dev/server-rspack.cjs`);
      await assertFileExist(appDir, `${buildDir}/main-dev/server-meteor.js`);

      // node_modules/.cache is rspack scratch — must not leak into the server bundle.
      await assertPathNotExist(appDir, '.meteor/local/build/programs/server/npm/node_modules/.cache');

      const webSocketUrls = [];
      const browserMessages = [];
      const recordWebSocket = socket => webSocketUrls.push(socket.url());
      const recordBrowserMessage = message => browserMessages.push(message.text());
      const recordPageError = error => browserMessages.push(error.message);
      const observePage = Boolean(customAssertions?.afterRun);
      if (observePage) {
        page.on('websocket', recordWebSocket);
        page.on('console', recordBrowserMessage);
        page.on('pageerror', recordPageError);
      }

      try {
        if (!skipClient) {
          // Assert that the Meteor app is running correctly
          await assertMeteorReactApp(port, {
            title: appName,
            pathPrefix: urlPathPrefix,
          });

          // Assert that the app is using Rspack
          await assertRspackScriptTag(port, true, {
            pathPrefix: urlPathPrefix,
          });

          // Assert that the body has the expected CSS styles
          await assertBodyStyles({
            'padding': '10px',
            'font-family': 'sans-serif'
          });
        }

        if (observePage) {
          await customAssertions.afterRun({
            tempDir,
            port,
            meteorProcess,
            result,
            webSocketUrls,
            browserMessages,
          });
        }
      } finally {
        if (observePage) {
          page.removeListener('websocket', recordWebSocket);
          page.removeListener('console', recordBrowserMessage);
          page.removeListener('pageerror', recordPageError);
        }
      }

      // Update the client code
      if (!skipClient) {
        await withConsoleCapture(page, async allConsoleLogs => {
          await appendFileContent(tempDir, filePaths.client, {
            content: customUpdates.devClient(customMessages.devClient),
          });
          await waitForMeteorOutput(allConsoleLogs, customMessages.devClient, {
            timeout: process.env.CI ? 90000 : 30000,
          });

          // Run custom assertions if provided
          if (customAssertions && customAssertions.afterRunRebuildClient) {
            await customAssertions.afterRunRebuildClient({
              tempDir,
              port,
              meteorProcess,
              result,
              allConsoleLogs
            });
          }
        });
      }

      // Update the server code
      await appendFileContent(tempDir, filePaths.server, {
        content: customUpdates.devServer(customMessages.devServer),
      });
      await waitForMeteorOutput(
        result.outputLines,
        customMessages.devServer
      );

      // Run custom assertions if provided
      if (customAssertions && customAssertions.afterRunRebuildServer) {
        await customAssertions.afterRunRebuildServer({ tempDir, port, meteorProcess, result });
      }

      if (verbose && !skipEnvCheck) {
        await waitForMeteorOutput(
          result.outputLines,
          /.*isDevelopment:.*true.*/
        );
        await waitForMeteorOutput(
          result.outputLines,
          /.*isRun:.*true.*/
        );
      }

      // Wait for a margin
      await wait(WAIT_ON);

      // Kill the meteor process
      await killMeteorProcess(meteorProcess);

      // Ensure any process on the port is killed
      await killProcessByPort([port, devServerPortStr]);
    });

    test(`"meteor run --production" / should run and rebuild the app with Rspack in production`, async () => {
      // Run the Meteor app and wait for "restarted at" output
      const result = await runMeteorApp(tempDir, port, {
        waitForOutput: "=> App running at",
        commandOptions: ['--production'],
        isMonorepo,
        monorepoAppPath,
        skipWaitOn: skipClient,
        mongoWatchdog,
        failOnOutput,
        env: { ...env, ...(env.meteorRunProduction || {}) },
        waitOnPath: urlPathPrefix,
      });
      meteorProcess = result.meteorProcess;

      // Wait for a margin
      await wait(WAIT_ON);

      // Assert that the app files exists
      if (!skipClient) {
        await assertFileExist(appDir, `${buildDir}/main-prod/client-entry.js`);
        await assertFileExist(appDir, `${buildDir}/main-prod/client-rspack.js`);
        await assertFileExist(appDir, `${buildDir}/main-prod/client-meteor.js`);
      }
      await assertFileExist(appDir, `${buildDir}/main-prod/server-entry.js`);
      await assertFileExist(appDir, `${buildDir}/main-prod/server-rspack.js`);
      await assertFileExist(appDir, `${buildDir}/main-prod/server-meteor.js`);

      if (!skipClient) {
        await assertFileExist(appDir, `${buildDir}/main-prod/index.html`);
      }

      await assertFileExist(tempDir, filePaths.server);

      if (!skipClient) {
        // Assert that the Meteor app is running correctly
        await assertMeteorReactApp(port, {
          title: appName,
          pathPrefix: urlPathPrefix,
        });

        // Assert that the app is using Rspack
        await assertRspackScriptTag(port, false, {
          pathPrefix: urlPathPrefix,
        });

        // Assert that the body has the expected CSS styles
        await assertBodyStyles({
          'padding': '10px',
          'font-family': 'sans-serif'
        });
      }

      // Run custom assertions if provided
      if (customAssertions && customAssertions.afterRunProduction) {
        await customAssertions.afterRunProduction({ tempDir, port, meteorProcess, result });
      }

      // Update the client code
      if (!skipClient) {
        await withConsoleCapture(page, async allConsoleLogs => {
          await appendFileContent(tempDir, filePaths.client, {
            content: customUpdates.prodClient(customMessages.prodClient),
          });
          await waitForMeteorOutput(allConsoleLogs, customMessages.prodClient, {
            timeout: process.env.CI ? 90000 : 30000,
          });

          // Run custom assertions if provided
          if (customAssertions && customAssertions.afterRunProductionRebuildClient) {
            await customAssertions.afterRunProductionRebuildClient({
              tempDir,
              port,
              meteorProcess,
              result,
              allConsoleLogs
            });
          }
        });
      }

      // Update the server code
      await appendFileContent(tempDir, filePaths.server, {
        content: customUpdates.prodServer(customMessages.prodServer),
      });
      await waitForMeteorOutput(
        result.outputLines,
        customMessages.prodServer
      );

      // Run custom assertions if provided
      if (customAssertions && customAssertions.afterRunProductionRebuildServer) {
        await customAssertions.afterRunProductionRebuildServer({ tempDir, port, meteorProcess, result });
      }

      if (verbose && !skipEnvCheck) {
        await waitForMeteorOutput(
          result.outputLines,
          /.*isProduction:.*true.*/
        );
        await waitForMeteorOutput(
          result.outputLines,
          /.*isRun:.*true.*/
        );
      }

      // Wait for a margin
      await wait(WAIT_ON);

      // Kill the meteor process
      await killMeteorProcess(meteorProcess);

      // Ensure any process on the port is killed
      await killProcessByPort([port, devServerPortStr]);
    });

    // Conditional test for bundle-visualizer in production mode
    if (testBundleVisualizer) {
      test(`"meteor run --extra-packages bundle-visualizer --production" / should run with bundle-visualizer in production mode`, async () => {
        // Run the Meteor app with bundle-visualizer in production mode
        const result = await runMeteorApp(tempDir, port, {
          waitForOutput: "=> App running at",
          commandOptions: ['--extra-packages', 'bundle-visualizer', '--production'],
          isMonorepo,
          monorepoAppPath,
          env: env.meteorRunProduction
        });
        meteorProcess = result.meteorProcess;

        // Wait for a margin
        await wait(WAIT_ON);

        // Assert that the app files exists
        await assertFileExist(appDir, `${buildDir}/main-prod/client-entry.js`);
        await assertFileExist(appDir, `${buildDir}/main-prod/client-rspack.js`);
        await assertFileExist(appDir, `${buildDir}/main-prod/client-meteor.js`);
        await assertFileExist(appDir, `${buildDir}/main-prod/server-entry.js`);
        await assertFileExist(appDir, `${buildDir}/main-prod/server-rspack.js`);
        await assertFileExist(appDir, `${buildDir}/main-prod/server-meteor.js`);
        await assertFileExist(appDir, `${buildDir}/main-prod/index.html`);

        // Assert that the Meteor app is running correctly
        await assertMeteorReactApp(port, { title: appName });

        // Wait for bundle-visualizer ports to be available
        console.log('Waiting for bundle-visualizer ports 8081 and 8082 to be available...');
        try {
          await waitOn({
            resources: [
              `http-get://localhost:8081`,
              `http-get://localhost:8082`
            ],
            timeout: 30000
          });
          console.log('Bundle-visualizer ports 8081 and 8082 are available');
        } catch (error) {
          console.error('Error waiting for bundle-visualizer ports:', error);
          throw error;
        }

        // Run custom assertions if provided
        if (customAssertions && customAssertions.afterRunBundleVisualizer) {
          await customAssertions.afterRunBundleVisualizer({ tempDir, port, meteorProcess, result });
        }

        // Wait for a margin
        await wait(WAIT_ON);

        // Kill the meteor process
        await killMeteorProcess(meteorProcess);

        // Ensure any process on the port is killed
        await killProcessByPort([port, devServerPortStr]);
      });
    }

    test(`"meteor test${testFullApp ? ' --full-app' : ''}" / should run tests with Rspack`, async () => {
      const result = await runMeteorTests(tempDir, port, {
        waitForOutput: skipTestClient
          ? 'TEST_CLIENT=0'
          : '=> App running at',
        commandOptions: testFullApp ? ['--full-app'] : [],
        checkTestResults: false,
        isMonorepo,
        monorepoAppPath,
        testClient: !skipTestClient,
        mongoWatchdog,
        failOnOutput,
        env: { ...env, ...(env.meteorTest || {}) },
      });
      meteorProcess = result.meteorProcess;

      // Wait for a margin
      await wait(WAIT_ON);

      const isTestModule = filePaths.test && !filePaths.testClient && !filePaths.testServer;

      // Assert that the app files exists
      if (!skipClient) {
        await assertFileExist(appDir, `${testBuildDir}/client-entry.js`);
        await assertFileExist(appDir, `${testBuildDir}/client-rspack.js`);
        await assertFileExist(appDir, `${testBuildDir}/client-meteor.js`);
      }
      await assertFileExist(appDir, `${testBuildDir}/server-entry.js`);
      await assertFileExist(appDir, `${testBuildDir}/server-rspack.js`);
      await assertFileExist(appDir, `${testBuildDir}/server-meteor.js`);

      // Run custom assertions if provided
      if (customAssertions && customAssertions.afterTest) {
        await customAssertions.afterTest({ tempDir, port, meteorProcess, result });
      }

      // Update the test code
      if (isTestModule) {
        if (filePaths.test) {
          await appendFileContent(tempDir, filePaths.test, {
            content: customUpdates.test(customMessages.test),
          });
          await waitForMeteorOutput(result.outputLines, customMessages.test);
        }
      } else {
        if (!skipClient && filePaths.testClient) {
          await appendFileContent(tempDir, filePaths.testClient, {
            content: customUpdates.test(customMessages.testClient),
          });
          await waitForMeteorOutput(
            result.outputLines,
            customMessages.testClient
          );
        }

        if (filePaths.testServer) {
          await appendFileContent(tempDir, filePaths.testServer, {
            content: customUpdates.test(customMessages.testServer),
          });
          await waitForMeteorOutput(
            result.outputLines,
            customMessages.testServer
          );
        }
      }

      if (verbose && !skipEnvCheck) {
        await waitForMeteorOutput(
          result.outputLines,
          /.*isDevelopment:.*true.*/
        );
        await waitForMeteorOutput(
          result.outputLines,
          /.*isTest:.*true.*/
        );
      }

      // Run custom assertions if provided
      if (customAssertions && customAssertions.afterTestRebuild) {
        await customAssertions.afterTestRebuild({ tempDir, port, meteorProcess, result });
      }

      // Kill the meteor process
      await killMeteorProcess(meteorProcess);

      // Ensure any process on the port is killed
      await killProcessByPort(port);
    });

    test(`"meteor test${testFullApp ? ' --full-app' : ''} --once" / should run tests once with Rspack`, async () => {
      // Test the app with Rspack once
      const result = await runMeteorTests(tempDir, port, {
        waitForOutput: skipTestClient
          ? 'TEST_CLIENT=0'
          : '=> App running at',
        commandOptions: testFullApp ? ['--full-app', '--once'] : ['--once'],
        checkTestResults: true,
        isMonorepo,
        monorepoAppPath,
        testClient: !skipTestClient,
        mongoWatchdog,
        failOnOutput,
        env: { ...env, ...(env.meteorTestOnce || {}) },
      });

      // Wait for a margin
      await wait(WAIT_ON);

      // Assert that the app files exists
      await assertFileExist(appDir, `${testBuildDir}/client-entry.js`);
      await assertFileExist(appDir, `${testBuildDir}/client-rspack.js`);
      await assertFileExist(appDir, `${testBuildDir}/client-meteor.js`);
      await assertFileExist(appDir, `${testBuildDir}/server-entry.js`);
      await assertFileExist(appDir, `${testBuildDir}/server-rspack.js`);
      await assertFileExist(appDir, `${testBuildDir}/server-meteor.js`);

      if (verbose && !skipEnvCheck) {
        await waitForMeteorOutput(
          result.outputLines,
          /.*isDevelopment:.*true.*/
        );
        await waitForMeteorOutput(
          result.outputLines,
          /.*isTest:.*true.*/
        );
      }

      // Run custom assertions if provided
      if (customAssertions && customAssertions.afterTestOnce) {
        await customAssertions.afterTestOnce({ tempDir, port, result });
      }

      // Ensure any process on the port is killed
      await killProcessByPort(port);
    });

    test(`"meteor build" / should build and run the app with Rspack`, async () => {
      // Build the app with Rspack
      const { buildOutputDir, processResult: result } = await buildMeteorApp(tempDir, {
        commandOptions: ['--directory'],
        captureOutput: true,
        isMonorepo,
        monorepoAppPath,
        env: env.meteorBuild
      });

      // Wait for a margin
      await wait(WAIT_ON);

      if (verbose && !skipEnvCheck) {
        await waitForMeteorOutput(
          result.outputLines,
          /.*isProduction:.*true.*/
        );
        await waitForMeteorOutput(
          result.outputLines,
          /.*isBuild:.*true.*/
        );
      }

      try {
        // Assert that the build output directory exists
        const buildDirExists = await fs.pathExists(buildOutputDir);
        expect(buildDirExists).toBe(true);

        // Assert that the main.js file exists
        expect(await fs.pathExists(`${buildOutputDir}/bundle/main.js`)).toBe(true);

        // Assert that the server/package.json file exists
        expect(await fs.pathExists(`${buildOutputDir}/bundle/programs/server/package.json`)).toBe(true);
        expect(await fs.pathExists(`${buildOutputDir}/bundle/programs/server/program.json`)).toBe(true);

        // Assert that the [web.browser|web.browser.legacy]/program.json file exists
        expect(await fs.pathExists(`${buildOutputDir}/bundle/programs/web.browser/program.json`)).toBe(true);
        expect(await fs.pathExists(`${buildOutputDir}/bundle/programs/web.browser.legacy/program.json`)).toBe(true);

        // node_modules/.cache is rspack scratch — must not leak into the built bundle.
        await assertPathNotExist(buildOutputDir, 'bundle/programs/server/npm/node_modules/.cache');

        // Run npm install in the server directory
        console.log('Running npm install in the server directory...');
        const serverDir = path.join(buildOutputDir, 'bundle', 'programs', 'server');
        const npmInstallResult = await execa('npm', ['install'], {
          cwd: serverDir,
          stdio: 'inherit',
          shell: true,
        });

        // Check if the npm install command was successful
        expect(npmInstallResult.exitCode).toBe(0);

        // Check for the existence of specified file paths in the bundle
        const fileCheckResults = {};
        if (checkBundleFilePaths.length > 0) {
          console.log(`Checking for existence of ${checkBundleFilePaths.length} file paths in the bundle...`);

          // Check each file path
          for (const filePath of checkBundleFilePaths) {
            const fullPath = path.join(buildOutputDir, 'bundle', filePath);
            try {
              const exists = await fs.pathExists(fullPath);
              fileCheckResults[filePath] = exists;
              console.log(`Checking file ${filePath}: ${exists ? 'exists' : 'does not exist'}`);
              expect(exists).toBe(true);
            } catch (error) {
              console.error(`Error checking file ${filePath}:`, error);
              fileCheckResults[filePath] = false;
              expect(false).toBe(true); // This will fail the test
            }
          }
        }

        // Run custom assertions if provided
        if (customAssertions && customAssertions.afterBuild) {
          await customAssertions.afterBuild({
            tempDir,
            buildOutputDir,
            result,
            fileCheckResults,
          });
        }

        // Boot the built bundle to verify it actually runs, not just that the
        // expected files exist. Needs a MongoDB; startMongo reuses the dev
        // bundle's mongod and skips gracefully when neither it nor MONGO_URL
        // is available.
        if (testBuiltApp || runBuiltBundle) {
          const mongo = await startMongo();
          if (!mongo) {
            if (runBuiltBundle) {
              throw new Error('Built-bundle regression requires MongoDB. Set MONGO_URL or provide the dev bundle mongod.');
            }
            console.warn('Skipping built-app boot check: no bundled mongod and no MONGO_URL set.');
          } else {
            let builtApp;
            try {
              builtApp = await runBuiltApp(buildOutputDir, {
                port,
                pathPrefix: urlPathPrefix,
                mongoUrl: mongo.mongoUrl,
                skipNpmInstall: true, // npm install already ran above
                captureOutput: runBuiltBundle,
                env: env.builtApp,
              });
              console.log('Built app booted and is serving HTTP.');

              // Minimal common check: the built bundle renders the app in a
              // real browser (production assets load, app mounts, CSS applies).
              if (!skipClient) {
                await assertMeteorApp(port, { title: appName, pathPrefix: urlPathPrefix });
                await assertBodyStyles({
                  'padding': '10px',
                  'font-family': 'sans-serif',
                });
              }

              if (customAssertions && customAssertions.afterRunBuiltApp) {
                await customAssertions.afterRunBuiltApp({
                  tempDir, buildOutputDir, port, mongoUrl: mongo.mongoUrl,
                  outputLines: builtApp.outputLines,
                });
              }
            } finally {
              if (builtApp) await builtApp.stop();
              await mongo.stop();
              await killProcessByPort(port);
            }
          }
        }
      } finally {
        // Clean up the build output directory
        await cleanupTempDir(buildOutputDir);
      }
    });

    test(`"meteor reset" / should clear all caches and build artifacts`, async () => {
      // Derive METEOR_LOCAL_DIR-aware paths for assertions
      const resetEnv = { ...env, ...(env.meteorReset || {}) };
      const meteorLocalDirEnv = resetEnv.METEOR_LOCAL_DIR;
      const meteorLocalDirName = meteorLocalDirEnv
        ? path.basename(meteorLocalDirEnv.replace(/\\/g, '/'))
        : '';
      const localDirSuffix = meteorLocalDirName ? `-${meteorLocalDirName}` : '';

      // On retry, the prior attempt deleted the artifacts this test asserts on.
      // Re-seed by running meteor briefly so the assertFileExist checks below hold.
      if (isRetryAttempt()) {
        console.log('[retry] re-seeding build artifacts for meteor reset test');
        const seedResult = await runMeteorApp(tempDir, port, {
          waitForOutput: "=> App running at",
          waitOnPath: urlPathPrefix,
          isMonorepo,
          monorepoAppPath,
          skipWaitOn: skipClient,
          mongoWatchdog,
          failOnOutput,
          env: { ...env, ...(env.meteorRun || {}) },
        });
        await killMeteorProcess(seedResult.meteorProcess);
        await killProcessByPort([port, devServerPortStr]);
      }

      // Verify build artifacts exist from previous tests
      await assertFileExist(appDir, buildDir);
      await assertFileExist(appDir, 'node_modules/.cache/rspack');

      // Run meteor reset
      await runMeteorCommand("reset", [], appDir, {
        checkExitCode: true,
        env: resetEnv,
      });

      // Verify Rspack build artifacts removed
      await assertPathNotExist(appDir, buildDir);
      await assertPathNotExist(appDir, 'node_modules/.cache/rspack');
      await assertPathNotExist(appDir, assetsContext);
      await assertPathNotExist(appDir, chunksContext);
      await assertPathNotExist(appDir, `public/${assetsContext}`);
      await assertPathNotExist(appDir, `public/${chunksContext}`);

      // Also verify defaults are cleaned to prevent regressions
      await assertPathNotExist(appDir, '_build');
      await assertPathNotExist(appDir, 'public/build-assets');
      await assertPathNotExist(appDir, 'public/build-chunks');

      // When METEOR_LOCAL_DIR is set, also verify suffixed paths are cleaned
      if (localDirSuffix) {
        await assertPathNotExist(appDir, `${buildDir}${localDirSuffix}`);
        await assertPathNotExist(appDir, `${assetsContext}${localDirSuffix}`);
        await assertPathNotExist(appDir, `${chunksContext}${localDirSuffix}`);
        await assertPathNotExist(appDir, `public/${assetsContext}${localDirSuffix}`);
        await assertPathNotExist(appDir, `public/${chunksContext}${localDirSuffix}`);
        await assertPathNotExist(appDir, `_build${localDirSuffix}`);
        await assertPathNotExist(appDir, `public/build-assets${localDirSuffix}`);
        await assertPathNotExist(appDir, `public/build-chunks${localDirSuffix}`);
      }

      // Verify default .meteor/local caches are always cleaned
      await assertPathNotExist(appDir, '.meteor/local/build');
      await assertPathNotExist(appDir, '.meteor/local/bundler-cache');
      await assertPathNotExist(appDir, '.meteor/local/plugin-cache');

      // When METEOR_LOCAL_DIR is set, also verify custom local dir is cleaned
      if (meteorLocalDirEnv && meteorLocalDirEnv !== '.meteor/local') {
        await assertPathNotExist(appDir, `${meteorLocalDirEnv}/build`);
        await assertPathNotExist(appDir, `${meteorLocalDirEnv}/bundler-cache`);
        await assertPathNotExist(appDir, `${meteorLocalDirEnv}/plugin-cache`);
      }

      // Run custom assertions if provided
      if (customAssertions && customAssertions.afterReset) {
        await customAssertions.afterReset({ tempDir, appDir });
      }
    });
  };
}

/**
 * Helper function to test a Meteor skeleton
 * @param {Object} options - Options for the test
 * @param {string} options.skeletonName - Name of the skeleton to test (e.g., 'react', 'apollo', 'vue')
 * @param {string} options.title - Title to use for assertions (defaults to skeletonName if not provided)
 * @param {number} options.port - Port to run the app on
 * @param {string} options.meteorAppPath - Meteor app path relative to the created project root
 * @param {string} options.packageManager - Package manager used by the skeleton ("npm", "yarn", or "pnpm")
 * @param {Object} options.filePaths - File paths for the app
 * @param {string} options.filePaths.client - Client file path (e.g., 'client/main.jsx')
 * @param {string} options.filePaths.server - Server file path (e.g., 'server/main.js')
 * @param {string} options.filePaths.test - Test file path (e.g., 'tests/main.js')
 * @param {Object} options.customAssertions - Custom assertions to run after each step
 * @param {Function} options.customAssertions.afterCreate - Custom assertions to run after creating the app
 * @param {Function} options.customAssertions.afterRun - Custom assertions to run after running the app
 * @param {Function} options.customAssertions.afterRunProduction - Custom assertions to run after running the app in production mode
 * @param {Function} options.customAssertions.afterTestOnce - Custom assertions to run after running tests once
 * @param {Function} options.customAssertions.afterBuild - Custom assertions to run after building the app
 * @param {boolean} options.checkBodyStyles - Whether to check the body styles (default: true)
 * @param {boolean} options.checkAppTitle - Whether to check the Meteor app title (default: true)
 * @param {Object} options.bodyStyles - Expected CSS styles for the body
 * @param {boolean} options.skipTestClient - Whether to skip client-side tests (default: false)
 * @param {boolean} options.forceLocalRspack - Test an unpublished Rspack regression with the packed candidate, including on release branches
 * @param {string[]} options.checkBundleFilePaths - Array of file paths to check for existence in the bundle
 * @param {Function} options.beforeAllBehavior - Additional behavior to run in beforeAll
 * @param {Function} options.afterAllBehavior - Additional behavior to run in afterAll
 * @returns {Function} - Jest test function
 */
export function testMeteorSkeleton(options) {
  const {
    skeletonName,
    title = skeletonName, // Default to skeletonName if title is not provided
    port,
    meteorAppPath = ".",
    packageManager = "npm",
    forceLocalRspack = false,
    // Rspack dev server port. Defaults to 18080 to avoid colliding with dev servers
    // that some skeletons bundle on :8080 (e.g. Angular CLI's webpack-dev-server).
    devServerPort = 18080,
    filePaths = {
      client: "client/main.jsx",
      server: "server/main.js",
      test: "tests/main.js"
    },
    customAssertions = {},
    checkBodyStyles = true,
    checkAppTitle = true,
    bodyStyles,
    skipTestClient = false,
    checkBundleFilePaths = [],
    beforeAllBehavior,
    afterAllBehavior,
    // Per-phase env vars: { meteorRun, meteorRunProduction, meteorTest, meteorBuild }
    env = {},
    // Bare skeleton may not create build artifacts (e.g. _build, node_modules/.cache/rspack)
    skipBuildCacheCheck = false,
    // Assets context directory (default: 'build-assets')
    assetsContext = 'build-assets',
    // Chunks context directory (default: 'build-chunks')
    chunksContext = 'build-chunks',
    // Whether to boot the built bundle (node main.js) and verify it serves HTTP.
    // Requires MongoDB; uses the dev bundle's mongod, falling back to MONGO_URL.
    testBuiltApp = true,
  } = options;
  const devServerPortStr = String(devServerPort);

  return () => {
    let meteorProcess;
    let tempDir;
    let appDir;
    let appReady = false;
    let previousRspackDevServerPort;

    beforeAll(async () => {
      // Route this test's rspack dev server to the configured port so it doesn't
      // collide with dev servers bundled inside the app under test.
      previousRspackDevServerPort = process.env.RSPACK_DEVSERVER_PORT;
      process.env.RSPACK_DEVSERVER_PORT = devServerPortStr;

      // Run additional beforeAll behavior
      if (beforeAllBehavior) {
        await beforeAllBehavior({ tempDir, appDir, port });
      }

      // Ensure any process on the port is killed
      await killProcessByPort(port);
    }, SETUP_HOOK_TIMEOUT_MS);

    afterAll(async () => {
      // Clean up the temporary directory
      if (tempDir) {
        await cleanupTempDir(tempDir);
      }

      // Run additional afterAll behavior
      if (afterAllBehavior) {
        await afterAllBehavior({ tempDir, appDir, port });
      }

      // Restore the previous RSPACK_DEVSERVER_PORT so neighbouring describes aren't affected.
      if (previousRspackDevServerPort === undefined) {
        delete process.env.RSPACK_DEVSERVER_PORT;
      } else {
        process.env.RSPACK_DEVSERVER_PORT = previousRspackDevServerPort;
      }
    });

    beforeEach(async () => {
      // Ensure any process on the port is killed
      await killProcessByPort([port, devServerPortStr]);

      const currentTestName = expect.getState().currentTestName || '';
      const isCreateTest = currentTestName.includes(`"meteor create --${skeletonName}"`);

      // On retry, purge caches left by the failing attempt so the next one
      // recompiles from scratch. Skip when tempDir isn't set yet (e.g. retry
      // of the "meteor create" test, which allocates its own tempDir).
      if (isRetryAttempt() && tempDir) {
        if (isCreateTest && !appReady) {
          await cleanupTempDir(tempDir);
          tempDir = undefined;
          appDir = undefined;
        } else {
          await clearBuildArtifacts(appDir);
        }
      }

      if (!isCreateTest && !appReady) {
        throw new Error(
          `Cannot run the ${skeletonName} skeleton test because meteor create did not complete successfully.`
        );
      }
    });

    afterEach(async () => {
      await resetPlaywrightPage();

      // Kill the meteor process directly if it's still running.
      // This prevents port leaks when a test assertion fails mid-run.
      if (meteorProcess) {
        await killMeteorProcess(meteorProcess);
        meteorProcess = null;
      }

      // Safety net: reap anything the test orphaned before the next one runs.
      await killStrayAppProcesses();
    });

    test(`"meteor create --${skeletonName}" / should create a new Meteor ${skeletonName} app`, async () => {
      if (appReady) return;

      // Create a new Meteor app with the specified skeleton.
      // Track the spawned subprocess on the outer-scope `meteorProcess` so
      // `afterEach` can kill it if Jest times out the test mid-create — leaving
      // an orphaned `meteor create` running concurrently with the retry corrupts
      // the shared npm cache and produces broken symlinks in node_modules.
      const result = await createMeteorApp(skeletonName, skeletonName);
      tempDir = result.tempDir;
      appDir = path.join(tempDir, meteorAppPath);
      meteorProcess = result.meteorProcess;

      // Wait for the process to complete
      await meteorProcess;
      meteorProcess = null;

      // Check if the app directory exists
      const appDirExists = await fs.pathExists(appDir);
      expect(appDirExists).toBe(true);

      // Check if package.json exists
      const packageJsonPath = path.join(appDir, "package.json");
      const packageJsonExists = await fs.pathExists(packageJsonPath);
      expect(packageJsonExists).toBe(true);

      // Install packed local meteor-rspack so the app picks up the latest dev version
      await linkLocalRspack(appDir, { packageManager, forceLocal: forceLocalRspack });

      // Run custom assertions if provided
      if (customAssertions.afterCreate) {
        await customAssertions.afterCreate({ tempDir, appDir, packageJsonPath });
      }

      appReady = true;
    }, 360_000);

    test(`"meteor run" / should run the ${skeletonName} app`, async () => {
      // Run the newly created app
      const result = await runMeteorApp(appDir, port, {
        waitForOutput: "=> App running at",
        env: env.meteorRun
      });
      meteorProcess = result.meteorProcess;

      // Wait for a margin
      await wait(WAIT_ON);

      // Assert that the Meteor app is running correctly
      if (checkAppTitle) {
        await assertMeteorApp(port, { title });
      }

      if (checkBodyStyles) {
        // Assert that the body has the expected CSS styles
        await assertBodyStyles(bodyStyles || {
          "padding": "10px",
          "font-family": "sans-serif"
        });
      }

      // Run custom assertions if provided
      if (customAssertions.afterRun) {
        await customAssertions.afterRun({ tempDir, appDir, port, meteorProcess, result });
      }

      // Kill the meteor process
      await killMeteorProcess(meteorProcess);

      // Ensure any process on the port is killed
      await killProcessByPort(port);
    });

    test(`"meteor run --production" / should run the ${skeletonName} app in production mode`, async () => {
      // Run the app in production mode
      const result = await runMeteorApp(appDir, port, {
        waitForOutput: "=> App running at",
        commandOptions: ["--production"],
        env: env.meteorRunProduction
      });
      meteorProcess = result.meteorProcess;

      // Wait for a margin
      await wait(WAIT_ON);

      // Assert that the Meteor app is running correctly
      if (checkAppTitle) {
        await assertMeteorApp(port, { title });
      }

      if (checkBodyStyles) {
        // Assert that the body has the expected CSS styles
        await assertBodyStyles(bodyStyles || {
          "padding": "10px",
          "font-family": "sans-serif"
        });
      }

      // Run custom assertions if provided
      if (customAssertions.afterRunProduction) {
        await customAssertions.afterRunProduction({ tempDir, appDir, port, meteorProcess, result });
      }

      // Kill the meteor process
      await killMeteorProcess(meteorProcess);

      // Ensure any process on the port is killed
      await killProcessByPort(port);
    });

    test(`"meteor test --once" / should run tests once for the ${skeletonName} app`, async () => {
      // Install playwright as a dev dependency, pinned to the same version
      // as the test environment so pre-installed browser binaries are reused.
      const playwrightVersion = require('playwright/package.json').version;
      console.log(`Installing playwright@${playwrightVersion} as a dev dependency...`);
      const repoRoot = path.resolve(process.cwd(), "..", "..");
      const meteorBin = path.join(repoRoot, "meteor");
      if (packageManager === "pnpm") {
        await execa("corepack", [
          "pnpm", "add", "--save-dev", "--save-exact",
          `playwright@${playwrightVersion}`,
        ], {
          cwd: appDir,
          stdio: "inherit",
        });
      } else {
        await execa(meteorBin, [
          'npm', 'i', '--save-dev', '--save-exact', `playwright@${playwrightVersion}`
        ], {
          cwd: appDir,
          stdio: "inherit"
        });
      }
      await linkLocalRspack(appDir, { packageManager, forceLocal: forceLocalRspack });

      // Run tests once for the app
      const result = await runMeteorTests(appDir, port, {
        waitForOutput: skipTestClient ? "TEST_CLIENT=0" : "=> App running at",
        commandOptions: ["--once"],
        checkTestResults: true,
        testClient: !skipTestClient,
        env: { ...env, ...(env.meteorTest || {}) },
      });

      // Wait for a margin
      await wait(WAIT_ON);

      // Run custom assertions if provided
      if (customAssertions.afterTestOnce) {
        await customAssertions.afterTestOnce({ tempDir, appDir, port, result });
      }

      // Ensure any process on the port is killed
      await killProcessByPort(port);
    }, 300_000);

    test(`"meteor build" / should build and run the ${skeletonName} app`, async () => {
      // Build the app
      const { buildOutputDir, processResult: result } = await buildMeteorApp(appDir, {
        commandOptions: ["--directory"],
        captureOutput: true,
        env: { ...env, ...(env.meteorBuild || {}) },
      });

      // Wait for a margin
      await wait(WAIT_ON);

      try {
        // Assert that the build output directory exists
        const buildDirExists = await fs.pathExists(buildOutputDir);
        expect(buildDirExists).toBe(true);

        // Assert that the main.js file exists
        expect(await fs.pathExists(`${buildOutputDir}/bundle/main.js`)).toBe(true);

        // Assert that the server/package.json file exists
        expect(await fs.pathExists(`${buildOutputDir}/bundle/programs/server/package.json`)).toBe(true);
        expect(await fs.pathExists(`${buildOutputDir}/bundle/programs/server/program.json`)).toBe(true);

        // Assert that the [web.browser|web.browser.legacy]/program.json file exists
        expect(await fs.pathExists(`${buildOutputDir}/bundle/programs/web.browser/program.json`)).toBe(true);
        expect(await fs.pathExists(`${buildOutputDir}/bundle/programs/web.browser.legacy/program.json`)).toBe(true);

        // Check for the existence of specified file paths in the bundle
        const fileCheckResults = {};
        if (checkBundleFilePaths.length > 0) {
          console.log(`Checking for existence of ${checkBundleFilePaths.length} file paths in the bundle...`);

          // Check each file path
          for (const filePath of checkBundleFilePaths) {
            const fullPath = path.join(buildOutputDir, 'bundle', filePath);
            try {
              const exists = await fs.pathExists(fullPath);
              fileCheckResults[filePath] = exists;
              console.log(`Checking file ${filePath}: ${exists ? 'exists' : 'does not exist'}`);
              expect(exists).toBe(true);
            } catch (error) {
              console.error(`Error checking file ${filePath}:`, error);
              fileCheckResults[filePath] = false;
              expect(false).toBe(true); // This will fail the test
            }
          }
        }

        // Run custom assertions if provided
        if (customAssertions.afterBuild) {
          await customAssertions.afterBuild({ tempDir, appDir, buildOutputDir, result, fileCheckResults });
        }

        // Boot the built bundle to verify it actually runs, not just that the
        // expected files exist. Needs a MongoDB; startMongo reuses the dev
        // bundle's mongod and skips gracefully when neither it nor MONGO_URL
        // is available.
        if (testBuiltApp) {
          const mongo = await startMongo();
          if (!mongo) {
            console.warn('Skipping built-app boot check: no bundled mongod and no MONGO_URL set.');
          } else {
            let builtApp;
            try {
              builtApp = await runBuiltApp(buildOutputDir, {
                port,
                mongoUrl: mongo.mongoUrl,
                env: env.builtApp,
              });
              console.log('Built app booted and is serving HTTP.');

              // Minimal common check: the built bundle renders the app in a
              // real browser (production assets load, app mounts, CSS applies).
              if (checkAppTitle) {
                await assertMeteorApp(port, { title });
              }
              if (checkBodyStyles) {
                await assertBodyStyles(bodyStyles || {
                  'padding': '10px',
                  'font-family': 'sans-serif',
                });
              }

              if (customAssertions.afterRunBuiltApp) {
                await customAssertions.afterRunBuiltApp({
                  tempDir, appDir, buildOutputDir, port, mongoUrl: mongo.mongoUrl,
                });
              }
            } finally {
              if (builtApp) await builtApp.stop();
              await mongo.stop();
              await killProcessByPort(port);
            }
          }
        }
      } finally {
        // Clean up the build output directory
        await cleanupTempDir(buildOutputDir);
      }
    });

    test(`"meteor reset" / should clear all caches and build artifacts`, async () => {
      // Derive METEOR_LOCAL_DIR-aware paths for assertions
      const resetEnv = { ...env, ...(env.meteorReset || {}) };
      const meteorLocalDirEnv = resetEnv.METEOR_LOCAL_DIR;
      const meteorLocalDirName = meteorLocalDirEnv
        ? path.basename(meteorLocalDirEnv.replace(/\\/g, '/'))
        : '';
      const localDirSuffix = meteorLocalDirName ? `-${meteorLocalDirName}` : '';

      // On retry, the prior attempt deleted the artifacts this test asserts on.
      // Re-seed by running meteor briefly when the skeleton produces build caches.
      if (isRetryAttempt() && !skipBuildCacheCheck) {
        console.log('[retry] re-seeding build artifacts for meteor reset test');
        const seedResult = await runMeteorApp(appDir, port, {
          waitForOutput: "=> App running at",
          env: env.meteorRun,
        });
        await killMeteorProcess(seedResult.meteorProcess);
        await killProcessByPort([port, devServerPortStr]);
      }

      // Verify build artifacts exist from previous tests
      if (!skipBuildCacheCheck) {
        await assertFileExist(appDir, "_build");
        await assertFileExist(appDir, "node_modules/.cache/rspack");
      }

      // Run meteor reset
      await runMeteorCommand('reset', [], appDir, {
        checkExitCode: true,
        env: resetEnv,
      });

      // Verify Rspack build artifacts removed
      await assertPathNotExist(appDir, '_build');
      await assertPathNotExist(appDir, 'node_modules/.cache/rspack');
      await assertPathNotExist(appDir, 'node_modules/.cache/meteor');
      await assertPathNotExist(appDir, assetsContext);
      await assertPathNotExist(appDir, chunksContext);
      await assertPathNotExist(appDir, `public/${assetsContext}`);
      await assertPathNotExist(appDir, `public/${chunksContext}`);

      // Also verify defaults are cleaned to prevent regressions
      await assertPathNotExist(appDir, 'public/build-assets');
      await assertPathNotExist(appDir, 'public/build-chunks');

      // When METEOR_LOCAL_DIR is set, also verify suffixed paths are cleaned
      if (localDirSuffix) {
        await assertPathNotExist(appDir, `_build${localDirSuffix}`);
        await assertPathNotExist(appDir, `${assetsContext}${localDirSuffix}`);
        await assertPathNotExist(appDir, `${chunksContext}${localDirSuffix}`);
        await assertPathNotExist(appDir, `public/${assetsContext}${localDirSuffix}`);
        await assertPathNotExist(appDir, `public/${chunksContext}${localDirSuffix}`);
        await assertPathNotExist(appDir, `public/build-assets${localDirSuffix}`);
        await assertPathNotExist(appDir, `public/build-chunks${localDirSuffix}`);
      }

      // Verify default .meteor/local caches are always cleaned
      await assertPathNotExist(appDir, '.meteor/local/build');
      await assertPathNotExist(appDir, '.meteor/local/bundler-cache');
      await assertPathNotExist(appDir, '.meteor/local/plugin-cache');

      // When METEOR_LOCAL_DIR is set, also verify custom local dir is cleaned
      if (meteorLocalDirEnv && meteorLocalDirEnv !== '.meteor/local') {
        await assertPathNotExist(appDir, `${meteorLocalDirEnv}/build`);
        await assertPathNotExist(appDir, `${meteorLocalDirEnv}/bundler-cache`);
        await assertPathNotExist(appDir, `${meteorLocalDirEnv}/plugin-cache`);
      }

      // Run custom assertions if provided
      if (customAssertions.afterReset) {
        await customAssertions.afterReset({ tempDir, appDir });
      }
    });
  };
}

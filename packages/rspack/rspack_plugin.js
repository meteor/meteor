/**
 * @module rspack_plugin
 * @description Rspack Plugin for Meteor
 *
 * This is the main entry point for the Rspack plugin. It orchestrates the integration
 * between Rspack and Meteor by:
 * 1. Ensuring Rspack and related dependencies are installed
 * 2. Setting up the build context directory
 * 3. Configuring Meteor settings for Rspack
 * 4. Starting Rspack processes based on the Meteor command (run or build)
 * 5. Handling cleanup when the plugin is stopped
 *
 * The plugin uses top-level await to ensure asynchronous operations complete
 * before Meteor continues execution.
 */

// Import modules from lib
const {
  GLOBAL_STATE_KEYS,
} = require('./lib/constants');

const {
  ensureRspackInstalled,
  checkReactInstalled,
  checkAngularInstalled,
  checkTypescriptInstalled,
  ensureRspackReactInstalled,
} = require('./lib/dependencies');

const {
  ensureRspackBuildContextExists,
  ensureRspackConfigExists,
  cleanBuildContextFiles,
  bumpClientRuntimeBuildId,
} = require('./lib/build-context');
const { getClientArchitectureEntries, isClientArchitectureIncluded } = require('./lib/architectures');

const {
  startRspackClientServe,
  startRspackServerWatch,
  runRspackBuild,
  cleanup,
  cleanupSync,
  calculateDevServerPort,
  calculateRsdoctorClientPort,
  calculateRsdoctorServerPort,
  getConfigFilePath,
  getCustomConfigFilePath,
} = require('./lib/processes');

const {
  configureMeteorForRspack,
  applyDelegatedExtensions,
  applyDelegatedFiles,
} = require('./lib/config');

const {
  setupCompilationTracking,
  waitForFirstCompilation,
} = require('./lib/compilation');

const {
  getGlobalState,
  setGlobalState
} = require('meteor/tools-core/lib/global-state');

const {
  isMeteorAppRun,
  isMeteorAppBuild,
  isMeteorAppUpdate,
  getMeteorInitialAppEntrypoints,
  getMeteorAppEntrypoints,
  isMeteorAppTest,
  isMeteorAppTestWatch,
  isMeteorAppTestFullApp,
  isMeteorAppDevelopment,
  isMeteorAppProduction,
  isMeteorAppDebug,
  isMeteorAppConfigModernVerbose,
  isMeteorAppNative,
  isMeteorBundleVisualizerProject,
  setMeteorAppDir,
} = require('meteor/tools-core/lib/meteor');

const {
  logInfo,
  logError,
} = require('meteor/tools-core/lib/log');

const {
  getNpxCommand,
  getNpmCommand,
  getYarnCommand,
  isYarnProject,
} = require('meteor/tools-core/lib/npm');
const testRunnerBuildOptions = Plugin.getTestRunnerBuildOptions() || {};
setMeteorAppDir(testRunnerBuildOptions.projectRoot);
const isTestRunnerDependencyOnly =
  testRunnerBuildOptions.lifecycle === 'dependencies-only';
const isTestRunnerRuntime = testRunnerBuildOptions.lifecycle === 'runtime';
const dependencyOptions = { autoInstall: testRunnerBuildOptions.autoInstall };
const shouldRunRspackAppLifecycle = isMeteorAppRun() ||
  isMeteorAppBuild() ||
  isMeteorAppUpdate() ||
  isMeteorAppTest() && !isTestRunnerDependencyOnly ||
  isTestRunnerRuntime;
const shouldRunRspackCompilerLifecycle = isMeteorAppRun() ||
  isMeteorAppBuild() ||
  isMeteorAppTest() && !isTestRunnerDependencyOnly ||
  isTestRunnerRuntime;

if (isMeteorAppTest() && isTestRunnerDependencyOnly) {
  try {
    await ensureRspackInstalled(dependencyOptions);
  } catch (error) {
    logError(`Rspack plugin error: ${error.message}`);
    throw error;
  }
}

// Get entry points from Meteor configuration
let initialEntrypoints;
if (shouldRunRspackAppLifecycle) {
  initialEntrypoints = getMeteorInitialAppEntrypoints();

  // Check if mainClient and mainServer exist
  if (!initialEntrypoints?.mainServer && !isTestRunnerRuntime) {
    logError(`\n┌─────────────────────────────────────────────────`);
    logError(`│ ❌ Missing Required Entry Points`);
    logError(`└─────────────────────────────────────────────────`);
    logError(`Your project is missing the required entry points for Rspack.`);
    logError(`Please add the following to your package.json file:`);
    logError(`
{
  "meteor": {
    "mainModule": {
      "client": "client/main.js",
      "server": "server/main.js"
    }
  }
}
`);
    logError(`Make sure to replace the paths with your actual entry point files.`);

    throw new Error(
      "Missing required entry points. Please add meteor.mainModule.client and meteor.mainModule.server in your package.json file."
    );
  }

  setGlobalState(GLOBAL_STATE_KEYS.INITIAL_ENTRYPONTS, getMeteorAppEntrypoints());

  let isYarnProj = process.env.YARN_ENABLED === 'true';
  // Main entry point - using top-level await
  try {
    // Check if the project is a Yarn project and store the result in environment variable if not already set
    if (process.env.YARN_ENABLED === undefined) {
      isYarnProj = isYarnProject();
      process.env.YARN_ENABLED = isYarnProj ? 'true' : 'false';
    }
    if (isMeteorAppDebug() || isMeteorAppConfigModernVerbose()) {
      logInfo(`[i] Meteor Npx prefix: ${getNpxCommand([])?.prefix}`);
      logInfo(`[i] Meteor Npm prefix: ${getNpmCommand([])?.prefix}`);
      if (isYarnProj) {
        logInfo(`[i] Meteor Yarn prefix: ${getYarnCommand([])?.prefix}`);
      }
    }

    // Clean build context files only if they haven't been cleaned yet
    if (!isTestRunnerRuntime &&
        !getGlobalState(GLOBAL_STATE_KEYS.BUILD_CONTEXT_FILES_CLEANED)) {
      cleanBuildContextFiles();
      setGlobalState(GLOBAL_STATE_KEYS.BUILD_CONTEXT_FILES_CLEANED, true);
    }

    // Detect required Rspack deps. The engine in tools-core/lib/deps installs
    // them when `meteor.autoInstallDeps` is enabled (default) or prints a
    // copy-pasteable command when it is set to false.
    await ensureRspackInstalled(dependencyOptions);

    // Check if Rspack React is installed
    if (checkReactInstalled()) {
      await ensureRspackReactInstalled(dependencyOptions);
    }
  } catch (error) {
    logError(`Rspack plugin error: ${error.message}`);
    throw error;
  }
}

if (shouldRunRspackCompilerLifecycle) {
  try {
    // Check if Angular is installed
    checkAngularInstalled();

    // Check if TypeScript is installed
    checkTypescriptInstalled();

    // Ensure the Rspack build context directory exists
    ensureRspackBuildContextExists();

    // Ensure the rspack.config.js file exists at the project level
    ensureRspackConfigExists();

    // Configure Meteor settings for Rspack
    configureMeteorForRspack({
      isTestRunnerHost: isTestRunnerRuntime,
    });

    // Set native mode flag so the server module can skip dev proxy setup
    if (isMeteorAppNative()) {
      process.env.RSPACK_NATIVE = 'true';
    }

    // Calculate and set the devServerPort at boot
    if (!process.env.RSPACK_DEVSERVER_PORT) {
      process.env.RSPACK_DEVSERVER_PORT = calculateDevServerPort();
      if (isMeteorAppDebug() || isMeteorAppConfigModernVerbose()) {
        logInfo(`[i] Rspack DevServer Port: ${process.env.RSPACK_DEVSERVER_PORT}`);
      }
    }

    if (isMeteorAppDebug() || isMeteorAppConfigModernVerbose()) {
      const configFile = getConfigFilePath();
      logInfo(`[i] Rspack default config: ${configFile}`);
      const projectConfigFile = getCustomConfigFilePath();
      logInfo(`[i] Rspack custom config: ${projectConfigFile}`);
    }

    // Calculate and set the Rsdoctor client and server ports at boot only if bundle visualizer is enabled
    if (isMeteorBundleVisualizerProject()) {
      if (!process.env.RSDOCTOR_CLIENT_PORT) {
        process.env.RSDOCTOR_CLIENT_PORT = calculateRsdoctorClientPort();
        if (isMeteorAppDebug() || isMeteorAppConfigModernVerbose()) {
          logInfo(`[i] Rsdoctor Client Port: ${process.env.RSDOCTOR_CLIENT_PORT}`);
        }
      }

      if (!process.env.RSDOCTOR_SERVER_PORT) {
        process.env.RSDOCTOR_SERVER_PORT = calculateRsdoctorServerPort();
        if (isMeteorAppDebug() || isMeteorAppConfigModernVerbose()) {
          logInfo(`[i] Rsdoctor Server Port: ${process.env.RSDOCTOR_SERVER_PORT}`);
        }
      }
    }

    // Register cleanup handlers. SIGTERM is forwarded by orchestrators (Docker,
    // supervisord, IDE stop buttons) only to the meteor parent. Without an
    // explicit handler the rspack child orphans and keeps holding the devserver
    // port. cleanupSync runs first inside each signal handler so the group
    // signal goes out synchronously, before tool-env's once-handler re-raises
    // the signal and the parent terminates. The async cleanup that follows
    // waits for graceful close when there's time, and re-raises afterward.
    process.on('exit', cleanupSync);
    ['SIGINT', 'SIGTERM', 'SIGHUP'].forEach((sig) => {
      process.once(sig, async () => {
        cleanupSync();
        try {
          await cleanup();
        } catch (e) {
          // Best-effort: never block termination on a cleanup error.
        }
        process.kill(process.pid, sig);
      });
    });

    // Additional client architectures reuse the normal Rspack build and watch
    // pipeline. Wait for every first compilation before Meteor scans sources.
    const architectureBuilds = getClientArchitectureEntries()
      .filter(entry => isClientArchitectureIncluded(entry.arch))
      .map(entry => runRspackBuild({
        isClient: true,
        isServer: false,
        arch: entry.arch,
        isTest: isMeteorAppTest(),
        watch: isMeteorAppRun() || isMeteorAppTestWatch(),
        waitForFirstCompile: isMeteorAppRun() || isMeteorAppTestWatch(),
        onCompile: (_data, config) => {
          if (config.hasErrors) return;
          if (Array.isArray(config.delegatedFiles)) {
            applyDelegatedFiles(config.delegatedFiles, { arch: entry.arch });
          } else if (config.delegatedExtensions?.length) {
            applyDelegatedExtensions(config.delegatedExtensions, { arch: entry.arch });
          }
          if (config.isRebuild) bumpClientRuntimeBuildId(entry.arch);
        },
      }));

    // When running `meteor run` command
    if (isMeteorAppRun()) {
      // Setup compilation tracking and callbacks
      const {
        clientFirstCompile,
        serverFirstCompile,
        clientFirstCompilePromise,
        serverFirstCompilePromise,
        onCompileClient,
        onCompileServer,
      } = setupCompilationTracking();

      // For 'run' command, start Rspack in appropriate modes with distinct callbacks
      if (isMeteorAppDevelopment() && !isMeteorAppNative()) {
        if (initialEntrypoints?.mainClient) {
          startRspackClientServe({ onCompile: onCompileClient });
        }
        if (initialEntrypoints?.mainServer) {
          startRspackServerWatch({ onCompile: onCompileServer });
        }
      } else if (isMeteorAppProduction() || isMeteorAppNative()) {
        if (initialEntrypoints?.mainClient) {
          runRspackBuild({
            isClient: true,
            isServer: false,
            watch: true,
            onCompile: onCompileClient,
          });
        }
        if (initialEntrypoints?.mainServer) {
          runRspackBuild({
            isServer: true,
            isClient: false,
            watch: true,
            onCompile: onCompileServer,
          });
        }
      }

      // Wait for first compilation to complete
      const waitTarget =
        initialEntrypoints?.mainClient && initialEntrypoints?.mainServer
          ? 'both'
          : 'server';
      await waitForFirstCompilation(
        clientFirstCompile,
        serverFirstCompile,
        clientFirstCompilePromise,
        serverFirstCompilePromise,
        { target: waitTarget },
      );

      // When running `meteor test` command
    } else if (isMeteorAppTest() || isTestRunnerRuntime) {
      const initialEntrypoints = getMeteorInitialAppEntrypoints();
      const isTestFullApp = isMeteorAppTestFullApp();

      // Setup compilation tracking and callbacks
      const {
        clientFirstCompile,
        serverFirstCompile,
        clientFirstCompilePromise,
        serverFirstCompilePromise,
        onCompileClient,
        onCompileServer,
      } = setupCompilationTracking();

      // When testModule is specified for client or server, run Rspack considering those files
      if (initialEntrypoints?.testClient || initialEntrypoints?.testServer) {
        // In --full-app mode both main modules are aliased to the test-mode
        // run files (see configureMeteorForRspack), so both bundles must be
        // built even when only one test entrypoint is configured: the entry
        // file of a side without a test entrypoint still imports the app's
        // main module. Skipping a side would leave its `*-rspack.js` output
        // as the autogenerated placeholder and the app would never load
        // there (e.g. a blank browser page when only testModule.server is
        // set).
        const buildClient = !!initialEntrypoints?.testClient || isTestFullApp;
        const buildServer = !!initialEntrypoints?.testServer || isTestFullApp;

        if (buildClient) {
          runRspackBuild({
            isTest: true,
            isClient: true,
            isServer: false,
            watch: isMeteorAppTestWatch(),
            onCompile: onCompileClient,
            label: 'Test',
          });
        }

        if (buildServer) {
          runRspackBuild({
            isTest: true,
            isClient: false,
            isServer: true,
            watch: isMeteorAppTestWatch(),
            onCompile: onCompileServer,
            label: 'Test',
          });
        }

        // Wait for first compilation to complete. Only wait for the
        // sides that were actually started above: waiting for 'server'
        // when only a client test build is running (or vice versa)
        // would block forever.
        const waitTarget =
          buildClient && buildServer
            ? 'both'
            : buildClient
              ? 'client'
              : 'server';
        await waitForFirstCompilation(
          clientFirstCompile,
          serverFirstCompile,
          clientFirstCompilePromise,
          serverFirstCompilePromise,
        { target: waitTarget },
        );

        // When testModule is specified as a single file or not specified
        // (eager test-file discovery)
      } else {
        const providerTargets = !initialEntrypoints?.testModule &&
          testRunnerBuildOptions.targets;
        const buildClient = Boolean(initialEntrypoints?.testModule) ||
          (providerTargets ? Boolean(providerTargets.client) : isTestFullApp);
        const buildServer = Boolean(initialEntrypoints?.testModule) ||
          (providerTargets
            ? Boolean(providerTargets.server)
            : true);
        if (buildClient) {
          runRspackBuild({
            isTest: true,
            isTestModule: true,
            isClient: true,
            isServer: false,
            watch: isMeteorAppTestWatch(),
            onCompile: onCompileClient,
            label: 'Test',
          });
        }
        if (buildServer) {
          runRspackBuild({
            isTest: true,
            isTestModule: true,
            isClient: false,
            isServer: true,
            watch: isMeteorAppTestWatch(),
            onCompile: onCompileServer,
            label: 'Test',
          });
        }

        const waitTarget = buildClient && buildServer
          ? 'both'
          : buildClient
            ? 'client'
            : 'server';
        await waitForFirstCompilation(
          clientFirstCompile,
          serverFirstCompile,
          clientFirstCompilePromise,
          serverFirstCompilePromise,
          { target: waitTarget }
        );
      }

      // When running `meteor build` command
    } else if (isMeteorAppBuild()) {
      // For 'build' command, run Rspack build without watch mode
      // Run client and server builds in parallel and wait for both to complete
      const targetsToBuild = [
        initialEntrypoints?.mainClient &&
          runRspackBuild({ isClient: true, isServer: false }),
        initialEntrypoints?.mainServer &&
          runRspackBuild({ isServer: true, isClient: false }),
      ].filter(Boolean);
      await Promise.all(targetsToBuild);
    }
    await Promise.all(architectureBuilds);
  } catch (error) {
    logError(`Rspack plugin error: ${error.message}`);
    throw error;
  }
}

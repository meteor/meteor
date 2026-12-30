const fs = require('fs');
const path = require('path');

const { logError } = require("./log");
const { getGlobalState, setGlobalState } = require("./global-state");

// Normalize a path to always use forward slashes (POSIX style).
// Module identifiers must use '/' regardless of OS.
const toPosix = (p) => p.replace(/\\/g, '/');

/**
 * Returns the current working directory of the Meteor application.
 * @returns {string} The absolute path to the Meteor application directory.
 */
export function getMeteorAppDir() {
  return process.cwd();
}

/**
 * Reads and parses the package.json file of the Meteor application.
 * @param {string} [cwd] The directory containing the application's package.json file.
 * @returns {Object} The parsed content of the package.json file.
 */
export function getMeteorAppPackageJson(cwd = getMeteorAppDir()) {
  return JSON.parse(
    fs.readFileSync(path.join(cwd, 'package.json'), 'utf-8')
  );
}

/**
 * Retrieves the Meteor configuration from the application's package.json.
 * @returns {Object|undefined} The Meteor configuration object or undefined if not found.
 */
export function getMeteorAppConfig() {
  return typeof Plugin !== 'undefined' && typeof Plugin.getMeteorConfig === 'function'
    ? Plugin.getMeteorConfig()
    : getMeteorAppPackageJson()?.meteor;
}

const BARE_PORT_PATTERN = /^\d+$/;
const SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+\-.]*:\/\//;

/**
 * Extracts the port from a `--port` value. Mirrors how the CLI parses the
 * option, which accepts `port`, `[host:]port`, and a full URL, optionally
 * with a path (`3000`, `localhost:3060`, `[::]:3005`, `http://localhost:3060/`).
 * @param {string|number|undefined|null} value - The raw `--port`/`PORT` value.
 * @returns {string|undefined} The port digits, or undefined when the value
 * carries no port (e.g. a bare host such as `0.0.0.0`).
 */
export function parseMeteorAppPort(value) {
  if (value === undefined || value === null) {
    return undefined;
  }

  const raw = String(value).trim();
  if (BARE_PORT_PATTERN.test(raw)) {
    return raw;
  }

  try {
    const url = new URL(SCHEME_PATTERN.test(raw) ? raw : `http://${raw}`);
    return url.port || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Get Meteor's app port, without any host prefix `--port` may carry.
 * Callers derive other ports from it arithmetically, so it is always digits only.
 * @returns {string}
 */
export function getMeteorAppPort() {
  const rawPort =
    Package?.meteor?.global?.currentCommand?.options?.['port'] ||
    process.env.PORT;
  return parseMeteorAppPort(rawPort) || '3000';
}

/**
 * Retrieves the modern configuration from the application's package.json.
 * @returns {Object|undefined} The modern configuration object or undefined if not found.
 */
export function getMeteorAppConfigModern() {
  return getMeteorAppConfig()?.modern;
}

/**
 * Retrieves the verbose flag from the application's package.json.
 * @returns {boolean|undefined} The verbose flag or undefined if not found.
 */
export function isMeteorAppConfigModernVerbose() {
  return getMeteorAppConfigModern()?.verbose ||
    getMeteorAppConfigModern()?.transpiler?.verbose || false;
}

/**
 * Retrieves the auto install deps flag from the app's package.json.
 * @param {Object} [options]
 * @param {string} [options.cwd] Read configuration from this directory.
 * @returns {boolean}
 */
export function hasMeteorAppConfigAutoInstallDeps(options = {}) {
  const config = options.cwd
    ? getMeteorAppPackageJson(options.cwd)?.meteor
    : getMeteorAppConfig();
  const { autoInstallDeps = true } = config || {};
  return !!autoInstallDeps;
}

/**
 * Retrieves the entry points for the Meteor application from the configuration.
 * Uses Plugin.getMeteorConfig() if available, otherwise falls back to getMeteorAppConfig().
 * @returns {Object} An object containing the main and test entry points for client and server.
 * @returns {string|undefined} mainClient - The client main module path.
 * @returns {string|undefined} mainServer - The server main module path.
 * @returns {string|undefined} testClient - The client test module path.
 * @returns {string|undefined} testServer - The server test module path.
 */
export function getMeteorAppEntrypoints() {
  const meteorConfig = getMeteorAppConfig();
  const testModule = meteorConfig?.testModule;
  const sharedTestModule = typeof testModule === "string"
    ? testModule
    : undefined;

  return {
    mainClient: meteorConfig?.mainModule?.client,
    mainServer: meteorConfig?.mainModule?.server,
    testClient: testModule?.client || sharedTestModule,
    testServer: testModule?.server || sharedTestModule,
  };
}

/**
 * Retrieves the initial entry points for the Meteor application from the package.json.
 * @returns {Object} An object containing the main and test entry points for client and server.
 * @returns {string|undefined} mainClient - The client main module path.
 * @returns {string|undefined} mainClientHtml - The client main html path.
 * @returns {string|undefined} mainServer - The server main module path.
 * @returns {string|undefined} testClient - The client test module path.
 * @returns {string|undefined} testServer - The server test module path.
 */
export function getMeteorInitialAppEntrypoints() {
  const meteorConfig = getMeteorAppPackageJson()?.meteor;
  const mainClient = meteorConfig?.mainModule?.client;

  let mainClientHtml;
  if (mainClient) {
    const clientDir = path.dirname(mainClient);
    const clientBasename = path.basename(mainClient, path.extname(mainClient));
    const htmlPath = path.join(
      getMeteorAppDir(),
      clientDir,
      `${clientBasename}.html`
    );

    if (fs.existsSync(htmlPath)) {
      mainClientHtml = toPosix(path.join(clientDir, `${clientBasename}.html`));
    } else {
      // Find first html in entry folder
      const files = fs.readdirSync(path.join(getMeteorAppDir(), clientDir));
      const htmlFile = files.find((file) => path.extname(file) === ".html");
      if (htmlFile) {
        mainClientHtml = toPosix(path.join(clientDir, htmlFile));
      }
    }
  }

  return {
    mainClient,
    mainClientHtml,
    mainServer: meteorConfig?.mainModule?.server,
    ...(meteorConfig?.testModule?.client && {
      testClient: meteorConfig?.testModule?.client,
    }),
    ...(meteorConfig?.testModule?.server && {
      testServer: meteorConfig?.testModule?.server,
    }),
    ...(!meteorConfig?.testModule?.client &&
      !meteorConfig?.testModule?.server && {
        testModule: meteorConfig?.testModule,
      }),
  };
}

/**
 * Checks if the current Meteor project is configured as test module.
 * @returns {boolean}
 */
export function isMeteorAppTestModule() {
  return getMeteorInitialAppEntrypoints().testModule != null;
}

/**
 * Sets the Meteor application entry points in environment variables.
 * @param {Object} options - The entry points configuration object.
 * @param {string} [options.mainClient] - The client main module path.
 * @param {string} [options.mainServer] - The server main module path.
 * @param {Object} [options.mainModule] - Architecture-specific main entry overrides.
 * @param {string|Object} [options.testModule] - The test module path or architecture overrides.
 * @param {string} [options.testClient] - The client test module path.
 * @param {string} [options.testServer] - The server test module path.
 */
export function setMeteorAppEntrypoints({
  mainClient,
  mainServer,
  mainModule,
  testModule,
  testClient,
  testServer,
}) {
  if (mainModule && typeof mainModule === 'object') {
    process.env.METEOR_CONFIG_MAIN_MODULE = JSON.stringify(mainModule);
  }
  if (mainClient) {
    process.env.METEOR_CONFIG_CLIENT = mainClient;
  }
  if (mainServer) {
    process.env.METEOR_CONFIG_SERVER = mainServer;
  }
  if (testModule && typeof testModule === 'object') {
    process.env.METEOR_CONFIG_TEST_MODULE = JSON.stringify(testModule);
  }
  if (typeof testModule === 'string') {
    process.env.METEOR_CONFIG_TEST = testModule;
  } else {
    if (testClient) {
      process.env.METEOR_CONFIG_TEST_CLIENT = testClient;
    }
    if (testServer) {
      process.env.METEOR_CONFIG_TEST_SERVER = testServer;
    }
  }
  global.reinitializeMeteorConfig?.();
}

// Exported so tests can model a fresh build-plugin evaluation.
export const USER_METEOR_IGNORE_KEY = 'userMeteorIgnore';

/**
 * Records METEOR_IGNORE as the app author set it, before the first
 * setMeteorAppIgnore() call starts appending meteor-tool-specific patterns to
 * it. Integrations that hand the variable on to their own tooling need the
 * author's patterns alone: the appended ones mean nothing to them and, on
 * large projects, grow to tens of kilobytes.
 *
 * Called once as this module is evaluated, and idempotent because that is not
 * once per process: build-plugin sources are evaluated per Isopack instance,
 * and by the time a later instance runs, METEOR_IGNORE has already grown. The
 * value therefore lives in global state, which survives re-instantiation,
 * rather than in a module-level constant.
 */
export function captureUserMeteorIgnore() {
  if (getGlobalState(USER_METEOR_IGNORE_KEY) === undefined) {
    setGlobalState(USER_METEOR_IGNORE_KEY, process.env.METEOR_IGNORE || '');
  }
}

captureUserMeteorIgnore();

/**
 * Returns the METEOR_IGNORE patterns the app author set, without the ones
 * Meteor appends for its own bundler.
 *
 * Only meaningful inside meteor-tool — the CLI and its build plugins, where
 * setMeteorAppIgnore() does the appending. An app's server process inherits an
 * already-grown METEOR_IGNORE and never calls setMeteorAppIgnore(), so there is
 * no author-only value to recover there.
 *
 * @returns {string} Space-delimited ignore patterns, or an empty string.
 */
export function getUserMeteorIgnore() {
  return getGlobalState(USER_METEOR_IGNORE_KEY, '');
}

/**
 * Sets patterns to be ignored by the Meteor application in the environment variable.
 * Appends new patterns while deduplicating by keeping the last occurrence of
 * each exact pattern. This preserves gitignore-style "last match wins"
 * semantics while preventing unbounded growth.
 * @param {string|string[]} ignore - Space-delimited patterns or complete rules
 * for root-scoped entrypoints.
 * @param {Object} [options] - Ignore scope.
 * @param {boolean} [options.root=false] - Match build-tool rules from the app root only.
 * @param {string[]} [options.entrypoints] - Apply only when one of these modules is
 * the architecture's entrypoint. Omit to apply to all architectures.
 */
export function setMeteorAppIgnore(ignore, { root = false, entrypoints } = {}) {
  const envName = root ? 'METEOR_IGNORE_ROOT' : 'METEOR_IGNORE';
  const preserveRules = Array.isArray(ignore);
  if (preserveRules && (!root || !entrypoints)) {
    throw new TypeError('Complete ignore rules require root-scoped entrypoints');
  }
  const splitPatterns = patterns => (patterns || '').trim().split(/\s+/).filter(Boolean);
  const newPatterns = preserveRules ? ignore.filter(Boolean) : splitPatterns(ignore);

  if (newPatterns.length === 0) {
    return;
  }

  function appendPatterns(current) {
    const currentHasRules = Array.isArray(current);
    const currentPatterns = currentHasRules ? current : splitPatterns(current);
    const combinedPatterns = [...currentPatterns, ...newPatterns];
    const seenPatterns = new Set();
    const dedupedPatterns = [];

    for (let index = combinedPatterns.length - 1; index >= 0; index -= 1) {
      const pattern = combinedPatterns[index];

      if (!seenPatterns.has(pattern)) {
        seenPatterns.add(pattern);
        dedupedPatterns.push(pattern);
      }
    }
    dedupedPatterns.reverse();
    return preserveRules || currentHasRules ? dedupedPatterns : dedupedPatterns.join(' ');
  }

  if (entrypoints) {
    const byEntrypointEnv = `${envName}_BY_ENTRYPOINT`;
    const byEntrypoint = JSON.parse(process.env[byEntrypointEnv] || '{}');
    for (const entrypoint of entrypoints) {
      if (typeof entrypoint === 'string') {
        byEntrypoint[entrypoint] = appendPatterns(byEntrypoint[entrypoint]);
      }
    }
    process.env[byEntrypointEnv] = JSON.stringify(byEntrypoint);
  } else {
    process.env[envName] = appendPatterns(process.env[envName]);
  }
}

/**
 * Checks if the current Meteor command is 'run'.
 * @returns {boolean} True if the current command is 'run', false otherwise.
 */
export function isMeteorAppRun() {
  return Package?.meteor?.global?.currentCommand?.name === 'run';
}

/**
 * Checks if the current Meteor command is 'build'.
 * @returns {boolean} True if the current command is 'build', false otherwise.
 */
export function isMeteorAppBuild() {
  return ['build', 'deploy'].includes(Package?.meteor?.global?.currentCommand?.name);
}

// Flags used when evaluating native project configs and starting their CLI.
export function getNativeCommandEnv(platform) {
  return {
    METEOR_NATIVE_ANDROID: String(platform === 'android'),
    METEOR_NATIVE_IOS: String(platform === 'ios'),
    METEOR_RUN: String(isMeteorAppRun()),
    METEOR_BUILD: String(isMeteorAppBuild()),
    METEOR_DEBUG: String(!!isMeteorAppDebug()),
    METEOR_VERBOSE: String(!!isMeteorAppConfigModernVerbose()),
    NODE_ENV: isMeteorAppProduction() ? 'production' : (process.env.NODE_ENV || 'development'),
  };
}

/**
 * Checks if the current Meteor command is 'update'.
 * @returns {boolean} True if the current command is 'update', false otherwise.
 */
export function isMeteorAppUpdate() {
  return Package?.meteor?.global?.currentCommand?.name === 'update';
}

/**
 * Checks if the current Meteor command is 'add-platform'.
 * @returns {boolean} True if the current command is 'add-platform', false otherwise.
 */
export function isMeteorAppAddPlatform() {
  return Package?.meteor?.global?.currentCommand?.name === 'add-platform';
}

/**
 * Checks if the current Meteor command is 'test'.
 * @returns {boolean} True if the current command is 'test', false otherwise.
 */
export function isMeteorAppTest() {
  return Package?.meteor?.global?.currentCommand?.name === 'test';
}

/**
 * Checks if the current Meteor command is 'test' and is running in full app mode.
 * @returns {false|*}
 */
export function isMeteorAppTestFullApp() {
  return isMeteorAppTest() && !!Package?.meteor?.global?.currentCommand?.options?.['full-app'];
}

/**
 * Checks if the current Meteor command is 'test' and is running in watch mode.
 * @returns {boolean} True if the current command is 'test' and is running in watch mode, false otherwise.
 */
export function isMeteorAppTestWatch() {
  return isMeteorAppTest() && !Package?.meteor?.global?.currentCommand?.options?.once;
}

/**
 * Check if the current Meteor current command is running Android.
 * @returns {boolean}
 */
export function isMeteorAppNativeAndroid() {
  return Package?.meteor?.global?.currentCommand?.options?.args?.some(_arg =>
    ['android', 'android-device'].includes(_arg)
  );
}

/**
 * Check if the current Meteor current command is running iOS.
 * @returns {boolean}
 */
export function isMeteorAppNativeIos() {
  return Package?.meteor?.global?.currentCommand?.options?.args?.some(_arg =>
    ['ios', 'ios-device'].includes(_arg)
  );
}

/**
 * Checks if the current Meteor command is running native.
 * @returns {boolean}
 */
export function isMeteorAppNative() {
  const targets = Package?.meteor?.global?.currentCommand?.nativeTargets;
  return targets ? targets.length > 0 : isMeteorAppNativeAndroid() || isMeteorAppNativeIos();
}

/**
 * Returns the current native runtime mode when one is declared.
 * `METEOR_NATIVE_MODE` is the generic opt-in for any native integration, while
 * `METEOR_CAPACITOR_MODE` remains the existing Capacitor-specific fallback.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function getMeteorAppNativeMode(env = process.env) {
  if (env.METEOR_NATIVE_MODE) return env.METEOR_NATIVE_MODE;
  const targets = Package?.meteor?.global?.currentCommand?.nativeTargets;
  // An inherited Capacitor setting must not switch a different provider to
  // the dev server. Pass an explicit mode so Rspack won't re-read that env.
  if (env.METEOR_CAPACITOR_MODE && targets?.length &&
      !targets.some(target => target.provider === 'capacitor')) return 'bundled';
  return env.METEOR_CAPACITOR_MODE || '';
}

/**
 * Checks if the current native run is using direct-server livereload semantics.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
export function isMeteorAppNativeLivereload(env = process.env) {
  return isMeteorAppNative() && getMeteorAppNativeMode(env) === 'livereload';
}

/**
 * Checks if the Meteor application has the `capacitor` package added.
 * Package presence is the source of truth.
 * @returns {boolean}
 */
export function isMeteorCapacitorProject() {
  return getMeteorAppPackages().includes('capacitor');
}

/**
 * Checks whether the resolved CLI target belongs to Capacitor. Older command
 * contexts use the package list and mobile positional arguments.
 * @returns {boolean}
 */
export function isMeteorAppCapacitor() {
  const targets = Package?.meteor?.global?.currentCommand?.nativeTargets;
  return targets ? targets.some(target => target.provider === 'capacitor') :
    isMeteorCapacitorProject() && (isMeteorAppNativeAndroid() || isMeteorAppNativeIos());
}

/**
 * Checks if the Meteor application is running in development mode.
 * @returns {boolean} True if the application is in development mode, false otherwise.
 */
export function isMeteorAppDevelopment() {
  if (process.env.NODE_ENV) {
    return process.env.NODE_ENV !== 'production';
  }
  return Package.meteor?.Meteor.isDevelopment && !isMeteorAppBuild();
}

/**
 * Checks if the Meteor application is running in production mode.
 * @returns {boolean} True if the application is in production mode, false otherwise.
 */
export function isMeteorAppProduction() {
  if (process.env.NODE_ENV) {
    return process.env.NODE_ENV === 'production';
  }
  return Package.meteor?.Meteor.isProduction || isMeteorAppBuild();
}

/**
 * Checks if the Meteor application is running in debug mode.
 * @returns {boolean} True if the application is in debug mode, false otherwise.
 */
export function isMeteorAppDebug() {
  return Package.meteor?.Meteor.isDebug || (
    !!process.env.NODE_INSPECTOR_IPC ||
    !!process.env.VSCODE_INSPECTOR_OPTIONS ||
    Object.keys(global.currentCommand?.options || {}).some(function(_arg) {
      return ['inspect', 'debug', 'brk'].includes(_arg);
    })
  );
}

/**
 * Checks if the Meteor application is running with METEOR_PROFILE enabled.
 * @returns {boolean} True if METEOR_PROFILE is set, false otherwise.
 */
export function isMeteorAppProfile() {
  return !!process.env.METEOR_PROFILE;
}

/**
 * Sets a custom script URL for the Meteor application in the environment variable.
 * @param {string} scriptUrl - The URL of the custom script.
 * @param {Object} options
 * @param {string[]} options.archs - Restrict injection to these architectures.
 */
export function setMeteorAppCustomScriptUrl(scriptUrl, { archs } = {}) {
  process.env.METEOR_APP_CUSTOM_SCRIPT_URL = scriptUrl;
  if (archs) {
    process.env.METEOR_APP_CUSTOM_SCRIPT_ARCHS = JSON.stringify(archs);
  } else {
    delete process.env.METEOR_APP_CUSTOM_SCRIPT_ARCHS;
  }
}

/**
 * Retrieves a list of all packages installed in the Meteor application.
 * @returns {string[]} An array of package names.
 */
export function getMeteorAppPackages() {
  return Object.keys(Package?.meteor?.global?.packageVersionMap || {});
}

/**
 * Returns the platforms listed in `.meteor/platforms`. Prefers
 * Plugin.getPlatforms() (set by ProjectContext); falls back to the file.
 * @returns {string[]}
 */
export function getMeteorAppPlatforms() {
  if (typeof Plugin !== 'undefined' && typeof Plugin.getPlatforms === 'function') {
    const fromPlugin = Plugin.getPlatforms();
    if (Array.isArray(fromPlugin) && fromPlugin.length > 0) return fromPlugin;
  }
  const platformsPath = path.join(getMeteorAppDir(), '.meteor', 'platforms');
  try {
    return fs.readFileSync(platformsPath, 'utf8')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Gets all files and folders from the root level of the Meteor application.
 * @param {Object} options - Options for getting files and folders.
 * @param {boolean} [options.recursive=true] - Whether to scan directories recursively.
 * @param {Array<string>} [options.ignore=[]] - Patterns to ignore (e.g., ['node_modules', '.git']).
 * @param {boolean} [options.includeStats=false] - Whether to include file/folder stats in the result.
 * @param {string} [options.startPath] - Custom start path (defaults to Meteor app root).
 * @returns {Object} An object with 'files' and 'directories' arrays containing paths relative to the root.
 */
export function getMeteorAppFilesAndFolders(options = {}) {
  const {
    recursive = true,
    ignore = ['node_modules', '.git', '.meteor/local'],
    includeStats = false,
    startPath = getMeteorAppDir()
  } = options;

  // Helper function to check if a path should be ignored
  const shouldIgnore = (itemPath) => {
    const relativePath = path.relative(getMeteorAppDir(), itemPath);
    return ignore.some(pattern => {
      if (pattern.endsWith('/**')) {
        const dirPattern = pattern.slice(0, -3);
        return relativePath === dirPattern || relativePath.startsWith(`${dirPattern}/`);
      }
      return relativePath === pattern || relativePath.startsWith(`${pattern}/`);
    });
  };

  // Helper function to recursively scan directories
  const scanDirectory = (dirPath) => {
    const result = {
      files: [],
      directories: []
    };

    if (shouldIgnore(dirPath)) {
      return result;
    }

    try {
      const items = fs.readdirSync(dirPath);

      for (const item of items) {
        const itemPath = path.join(dirPath, item);

        // Skip if the item should be ignored
        if (shouldIgnore(itemPath)) {
          continue;
        }

        try {
          const stats = fs.statSync(itemPath);
          const relativePath = path.relative(getMeteorAppDir(), itemPath);

          if (stats.isDirectory()) {
            // Add directory to the result
            result.directories.push(
              includeStats ? { path: relativePath, stats } : relativePath
            );

            // Recursively scan subdirectories if recursive option is true
            if (recursive) {
              const subResult = scanDirectory(itemPath);
              result.files.push(...subResult.files);
              result.directories.push(...subResult.directories);
            }
          } else if (stats.isFile()) {
            // Add file to the result
            result.files.push(
              includeStats ? { path: relativePath, stats } : relativePath
            );
          }
        } catch (error) {
          // Skip items that can't be accessed
          logError(`=> Failed to access ${itemPath}: ${error.message}`);
        }
      }
    } catch (error) {
      logError(`=> Failed to read directory ${dirPath}: ${error.message}`);
    }

    return result;
  };

  // Start the scan from the specified path
  return scanDirectory(startPath);
}

/**
 * Requires a module relative to the Meteor tools directory.
 * @param {string} filePath - The path of the file to require, relative to the Meteor tools directory.
 * @returns {Object} The exported module from the required file.
 */
export function getMeteorToolsRequire(filePath) {
  const mainModule = global.process.mainModule;
  const absPath = mainModule.filename.split(path.sep).slice(0, -1).join(path.sep);
  return mainModule.require(path.resolve(absPath, filePath));
}

/**
 * Checks if the Meteor application is a Blaze project.
 * @returns {boolean} True if the application is a Blaze project, false otherwise.
 */
export function isMeteorBlazeProject() {
  return getMeteorAppPackages().includes('blaze') || getMeteorAppPackages().includes('blaze-html-templates');
}

/**
 * Checks if the application uses a Meteor HTML compiler.
 * @returns {boolean} True for Blaze templates or static HTML applications.
 */
export function isMeteorHtmlProject() {
  return isMeteorBlazeProject() || getMeteorAppPackages().includes('static-html');
}

/**
 * Checks if the Meteor application is a Blaze Hot project.
 * @returns {boolean} True if the application is a Blaze Hot project, false otherwise.
 */
export function isMeteorBlazeHotProject() {
  return isMeteorBlazeProject() && getMeteorAppPackages().includes('blaze-hot');
}

/**
 * Checks if the Meteor application is a Coffeescript project.
 * @returns {boolean}
 */
export function isMeteorCoffeescriptProject() {
  return getMeteorAppPackages().includes('coffeescript');
}

/**
 * Checks if the Meteor application is a Less project.
 * @returns {boolean} True if the application has the 'less' package, false otherwise.
 */
export function isMeteorLessProject() {
  return getMeteorAppPackages().includes('less');
}

/**
 * Checks if the Meteor application is a SCSS project.
 * @returns {boolean} True if the application has any package containing 'scss', false otherwise.
 */
export function isMeteorScssProject() {
  return getMeteorAppPackages().some(pkg => pkg.includes('scss'));
}

/**
 * Checks if the Meteor application is a Bundle Visualizer project.
 * @returns {boolean}
 */
export function isMeteorBundleVisualizerProject() {
  return getMeteorAppPackages().includes('bundle-visualizer');
}

/**
 * Checks if the Meteor application is a Typescript project.
 * @returns {boolean} True if the application is a Typescript project, false otherwise.
 */
export function isMeteorTypescriptProject() {
  return getMeteorAppPackages().includes('typescript');
}

/**
 * Checks if the current Meteor command is 'test-packages'.
 * @returns {boolean} True if the current command is 'test-packages', false otherwise.
 */
export function isMeteorPackagesTest() {
  return Package?.meteor?.global?.currentCommand?.name === 'test-packages';
}

/**
 * Gets the package directories from the environment variables.
 * @returns {string[]}
 */
export function getMeteorEnvPackageDirs() {
  function packageDirsFromEnvVar(envVar, delimiter = path.delimiter) {
    return process.env[envVar] && process.env[envVar].split(delimiter) || [];
  }
  return [
    // METEOR_PACKAGE_DIRS should use the arch-specific delimiter
    ...(packageDirsFromEnvVar('METEOR_PACKAGE_DIRS', path.delimiter || ':')),
    // PACKAGE_DIRS (deprecated) always used ':' separator (yes, even Windows)
    ...(packageDirsFromEnvVar('PACKAGE_DIRS', ':')),
  ];
}

/**
 * Spreads Meteor's TOOL_NODE_FLAGS to NODE_OPTIONS for proper inheritance
 * of Meteor-specific tool environment process variables.
 * Only spreads if TOOL_NODE_FLAGS_INHERIT is truthy (enabled by default).
 * @param {Object} env - The current environment variables
 * @returns {Object} The updated environment variables with NODE_OPTIONS
 */
export function inheritMeteorToolNodeFlags(env = {}) {
  const toolFlags = env.TOOL_NODE_FLAGS;
  if (!toolFlags) {
    return env;
  }

  // Check if spreading is enabled (default: true)
  // Only disable if TOOL_NODE_FLAGS_INHERIT is explicitly set to a falsy value
  // Treat "0" as falsy for this specific case
  const shouldSpread = env.TOOL_NODE_FLAGS_INHERIT !== undefined 
    ? (env.TOOL_NODE_FLAGS_INHERIT !== "0" && !!env.TOOL_NODE_FLAGS_INHERIT)
    : true;

  if (!shouldSpread) {
    return env;
  }

  return {
    ...env,
    NODE_OPTIONS: [toolFlags, env.NODE_OPTIONS]
      .filter(Boolean)
      .map(s => s.trim())
      .join(' '),
  };
}

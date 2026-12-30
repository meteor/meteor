const { DefinePlugin, BannerPlugin, NormalModuleReplacementPlugin } = require('@rspack/core');
const fs = require('fs');
const { inspect } = require('node:util');
const path = require('path');
const { merge } = require('rspack-merge');

const { cleanOmittedPaths, mergeSplitOverlap } = require("./lib/mergeRulesSplitOverlap.js");
const { getMeteorAppSwcConfig } = require('./lib/swc.js');
const HtmlRspackPlugin = require('./plugins/HtmlRspackPlugin.js');
const { RequireExternalsPlugin } = require('./plugins/RequireExtenalsPlugin.js');
const { BlazeTemplatesPlugin } = require('./plugins/BlazeTemplatesPlugin.js');
const { AssetExternalsPlugin } = require('./plugins/AssetExternalsPlugin.js');
const { AppDirectoryPlugin } = require('./plugins/AppDirectoryPlugin.js');
const {
  MeteorRspackOutputPlugin,
  extractDelegatedExtensions,
  extractDelegatedFiles,
} = require('./plugins/MeteorRspackOutputPlugin.js');
const { generateEagerTestFile } = require("./lib/test.js");
const { getMeteorIgnoreEntries, createIgnoreGlobConfig } = require("./lib/ignore");
const {
  compileWithMeteor,
  compileWithRspack,
  configureNativeAddonExternalization,
  consumeNativeAddonExternalizationConfig,
  setCache,
  splitVendorChunk,
  extendSwcConfig,
  replaceSwcConfig,
  makeWebNodeBuiltinsAlias,
  disablePlugins,
  outputMeteorRspack,
  enablePortableBuild,
  persistDevFiles,
  createPersistCallback,
} = require('./lib/meteorRspackHelpers.js');
const { loadUserAndOverrideConfig } = require('./lib/meteorRspackConfigHelpers.js');
const { prepareMeteorRspackConfig } = require("./lib/meteorRspackConfigFactory");
const { extractLocalDependencies } = require('./lib/localDependenciesHelpers.js');
const { createNativeAddonExternals } = require('./lib/nativeAddonExternals.js');

const { createTestClientNodePolyfillConfig } = require("./lib/testClientNodePolyfills.js");
const { createOutputTracker } = require('./lib/compilationOutput.js');
const { keepOutsideContexts } = require('./lib/clean.js');

// Safe require that doesn't throw if the module isn't found
function safeRequire(moduleName) {
  try {
    return require(moduleName);
  } catch (error) {
    if (
      error.code === 'MODULE_NOT_FOUND' &&
      error.message.includes(moduleName)
    ) {
      return null;
    }
    throw error; // rethrow if it's a different error
  }
}

// Persistent filesystem cache strategy
function createCacheStrategy(
  mode,
  side,
  { projectConfigPath, configPath, buildContext, outputDir, nativeMode } = {},
) {
  // Check for configuration files
  const tsconfigPath = path.join(process.cwd(), 'tsconfig.json');
  const hasTsconfig = fs.existsSync(tsconfigPath);
  const babelRcConfig = path.join(process.cwd(), '.babelrc');
  const hasBabelRcConfig = fs.existsSync(babelRcConfig);
  const babelJsConfig = path.join(process.cwd(), 'babel.config.js');
  const hasBabelJsConfig = fs.existsSync(babelJsConfig);
  const swcrcPath = path.join(process.cwd(), '.swcrc');
  const hasSwcrcConfig = fs.existsSync(swcrcPath);
  const swcJsPath = path.join(process.cwd(), 'swc.config.js');
  const hasSwcJsConfig = fs.existsSync(swcJsPath);
  const swcTsPath = path.join(process.cwd(), 'swc.config.ts');
  const hasSwcTsConfig = fs.existsSync(swcTsPath);
  const postcssConfigPath = path.join(process.cwd(), 'postcss.config.js');
  const hasPostcssConfig = fs.existsSync(postcssConfigPath);
  const packageLockPath = path.join(process.cwd(), 'package-lock.json');
  const hasPackageLock = fs.existsSync(packageLockPath);
  const yarnLockPath = path.join(process.cwd(), 'yarn.lock');
  const hasYarnLock = fs.existsSync(yarnLockPath);

  // Extract local dependencies from project config (e.g., plugin files)
  const localDependencies = projectConfigPath 
    ? extractLocalDependencies(projectConfigPath) 
    : [];

  // Build dependencies array
  const buildDependencies = [
    ...(projectConfigPath ? [projectConfigPath] : []),
    ...(configPath ? [configPath] : []),
    ...localDependencies,
    ...(hasTsconfig ? [tsconfigPath] : []),
    ...(hasBabelRcConfig ? [babelRcConfig] : []),
    ...(hasBabelJsConfig ? [babelJsConfig] : []),
    ...(hasSwcrcConfig ? [swcrcPath] : []),
    ...(hasSwcJsConfig ? [swcJsPath] : []),
    ...(hasSwcTsConfig ? [swcTsPath] : []),
    ...(hasPostcssConfig ? [postcssConfigPath] : []),
    ...(hasPackageLock ? [packageLockPath] : []),
    ...(hasYarnLock ? [yarnLockPath] : []),
  ].filter(Boolean);

  return {
    cache: {
      // Rebuild graphs with outdated directory decisions, including escaped paths.
      version: `cache-v4-${[mode, side, outputDir].filter(Boolean).join('-')}`,
      type: "persistent",
      storage: {
        type: "filesystem",
        // Rspack invalidates a persistent cache on version mismatch. Keep
        // development and production in separate directories so switching
        // between `meteor run` and `meteor build` leaves both caches warm.
        // Output directories also distinguish normal tests from full-app
        // tests: cached loaders can embed their Meteor module paths (#14805).
        // See meteor/meteor#14568.
        directory: `node_modules/.cache/rspack/${
          [buildContext, outputDir, side, mode, nativeMode].filter(Boolean).join('-') || 'default'
        }`,
      },
      ...(buildDependencies.length > 0 && {
        buildDependencies: buildDependencies,
      })
    },
  };
}

// SWC loader rule (JSX/JS)
function createSwcConfig({
  isTypescriptEnabled,
  isReactEnabled,
  isJsxEnabled,
  isTsxEnabled,
  externalHelpers,
  isDevEnvironment,
  isClient,
  isLegacy,
  isAngularEnabled,
}) {
  const defaultConfig = {
    jsc: {
      parser: {
        syntax: isTypescriptEnabled ? 'typescript' : 'ecmascript',
        ...(isTsxEnabled && { tsx: true }),
        ...(isJsxEnabled && { jsx: true }),
        ...(isAngularEnabled && { decorators: true }),
      },
      target: isLegacy ? 'es5' : isClient ? 'es2015' : 'es2024',
      ...(isReactEnabled && {
        transform: {
          react: {
            development: isDevEnvironment,
            ...(isClient && { refresh: isDevEnvironment }),
          },
        },
      }),
      externalHelpers,
    },
  };

  // Swcrc config not customizable
  const omitPaths = [
    'jsc.target',
  ];
  // Define warning function
  const warningFn = path => {
    console.warn(
      `[.swcrc] Ignored custom "${path}" — reserved for Meteor-Rspack integration.`,
    );
  };
  const customConfig = getMeteorAppSwcConfig() || {};
  const cleanedCustomConfig = cleanOmittedPaths(customConfig, { omitPaths, warningFn });
  const swcConfig = merge(defaultConfig, cleanedCustomConfig);
  return {
    test: /\.(?:[mc]?js|jsx|[mc]?ts|tsx)$/i,
    exclude: /node_modules|\.meteor\/local/,
    loader: "builtin:swc-loader",
    options: swcConfig,
  };
}

function createRemoteDevServerConfig(isNativeLivereload) {
  if (isNativeLivereload) {
    // Rspack's "auto" URL uses the page's protocol, host and port. Meteor
    // proxies /ws, so the native window needs only the configured server origin.
    return { client: { webSocketURL: "auto://0.0.0.0:0/ws" } };
  }
  const rootUrl = process.env.ROOT_URL;
  let hostname;
  let protocol;
  let port;

  if (rootUrl) {
    try {
      const url = new URL(rootUrl);
      // When ROOT_URL carries a path prefix (e.g. http://localhost:3000/live/),
      // the HMR websocket must connect through the app origin so it reaches
      // the /ws proxy Meteor mounts behind the prefix; connecting straight to
      // the dev server would use the wrong path. See meteor/meteor#14523.
      const pathPrefix = url.pathname.replace(/\/+$/, '');
      const webSocketPathname = pathPrefix
        ? { pathname: `${pathPrefix}/ws` }
        : {};
      // Detect if it's remote (not localhost or 127.x)
      const isLocal =
        url.hostname.includes('localhost') ||
        url.hostname.startsWith('127.') ||
        url.hostname.endsWith('.local');
      if (!isLocal || pathPrefix) {
        hostname = url.hostname;
        protocol = url.protocol === 'https:' ? 'wss' : 'ws';
        port = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80);

        return {
          client: {
            webSocketURL: {
              hostname,
              port,
              protocol,
              ...webSocketPathname,
            },
          },
        };
      }
    } catch (err) {
      console.warn(`Invalid ROOT_URL "${rootUrl}", falling back to localhost`);
    }
  }

  // If local doesn't provide any extra config
  return {};
}

/**
 * @param {{ isClient: boolean; isServer: boolean; isDevelopment?: boolean; isProduction?: boolean; isTest?: boolean }} Meteor
 * @param {{ mode?: string; clientEntry?: string; serverEntry?: string; clientOutputFolder?: string; serverOutputFolder?: string; chunksContext?: string; assetsContext?: string; serverAssetsContext?: string }} argv
 * @returns {Promise<import('@rspack/cli').Configuration[]>}
 */
module.exports = async function (inMeteor = {}, argv = {}) {
  // Transform Meteor env properties to proper boolean values
  const Meteor = { ...inMeteor };
  // Convert string boolean values to actual booleans
  for (const key in Meteor) {
    if (Meteor[key] === "true" || Meteor[key] === true) {
      Meteor[key] = true;
    } else if (Meteor[key] === "false" || Meteor[key] === false) {
      Meteor[key] = false;
    }
  }

  const isTestLike = !!Meteor.isTestLike;
  const swcExternalHelpers = !!Meteor.swcExternalHelpers;
  const isNative = !!Meteor.isNative;
  const isRspackServe = !!Meteor.RSPACK_SERVE;
  const nativeMode =
    Meteor.nativeMode ||
    process.env.METEOR_NATIVE_MODE ||
    process.env.METEOR_CAPACITOR_MODE ||
    '';
  const isNativeLivereload = isNative && nativeMode === 'livereload';
  const isClientDevServe =
    isRspackServe && !!Meteor.isRun && !!Meteor.isClient && !Meteor.isTest;
  const devServerPort = Meteor.devServerPort || 8080;

  const projectDir = process.cwd();
  const projectConfigPath =
    Meteor.projectConfigPath || path.resolve(projectDir, "rspack.config.js");

  // Determine context for bundles and assets
  const meteorLocalDirName = process.env.METEOR_LOCAL_DIR
    ? path.basename(process.env.METEOR_LOCAL_DIR.replace(/\\/g, "/"))
    : "";
  const buildContext =
    Meteor.buildContext ||
    process.env.RSPACK_BUILD_CONTEXT ||
    `_build${(meteorLocalDirName && `-${meteorLocalDirName}`) || ""}`;
  const assetsContext =
    Meteor.assetsContext ||
    process.env.RSPACK_ASSETS_CONTEXT ||
    `build-assets${(meteorLocalDirName && `-${meteorLocalDirName}`) || ""}`;
  const chunksContext =
    Meteor.chunksContext ||
    process.env.RSPACK_CHUNKS_CONTEXT ||
    `build-chunks${(meteorLocalDirName && `-${meteorLocalDirName}`) || ""}`;
  const clientOutputContext = Meteor.clientOutputContext || '';
  const clientOutputDir = path.resolve(projectDir, 'public', clientOutputContext);
  const clientChunkPrefix = clientOutputContext ? '' : `${chunksContext}/`;
  const clientAssetContext = path.posix.relative(clientOutputContext, assetsContext);

  // Compute build paths before loading user config (needed by Meteor helpers below)
  const outputPath = Meteor.outputPath;
  const outputDir = path.dirname(Meteor.outputPath || "");
  Meteor.buildOutputDir = path.resolve(projectDir, buildContext, outputDir);

  // Meteor flags derived purely from input; independent of loaded user/override configs
  const isTest = !!Meteor.isTest;
  const isClient = !!Meteor.isClient;
  const isServer = !!Meteor.isServer;
  const isLegacy = !!Meteor.isLegacy;
  Meteor.isLegacy = isLegacy;
  const arch = Meteor.arch;
  const isRun = !!Meteor.isRun;
  const isBuild = !!Meteor.isBuild;
  const isReactEnabled = !!Meteor.isReactEnabled;
  const isTestModule = !!Meteor.isTestModule;
  const isTestEager = !!Meteor.isTestEager;
  const isTestFullApp = !!Meteor.isTestFullApp;
  const isProfile = !!Meteor.isProfile;
  const isVerbose = !!Meteor.isVerbose;
  const configPath = Meteor.configPath;
  const testEntry = Meteor.testEntry;

  const isTypescriptEnabled = Meteor.isTypescriptEnabled || false;
  const isJsxEnabled =
    Meteor.isJsxEnabled || (!isTypescriptEnabled && isReactEnabled) || false;
  const isTsxEnabled =
    Meteor.isTsxEnabled || (isTypescriptEnabled && isReactEnabled) || false;
  const isBundleVisualizerEnabled = Meteor.isBundleVisualizerEnabled || false;
  const isAngularEnabled = Meteor.isAngularEnabled || false;
  const enableSwcExternalHelpers = !isServer && swcExternalHelpers;

  // Defined here so it can be called both before and after the first config load;
  // without loaded configs it falls through to argv/Meteor flags.
  const getModeFromConfig = (userConfig, overrideConfig) => {
    if (overrideConfig?.mode) return overrideConfig.mode;
    if (userConfig?.mode) return userConfig.mode;
    if (argv.mode) return argv.mode;
    if (Meteor.isProduction) return "production";
    if (Meteor.isDevelopment) return "development";
    return null;
  };

  // Initial mode before user/override configs are loaded
  const initialCurrentMode = getModeFromConfig();
  const initialIsProd = initialCurrentMode
    ? initialCurrentMode === "production"
    : !!Meteor.isProduction;
  const initialIsDev = initialCurrentMode
    ? initialCurrentMode === "development"
    : !!Meteor.isDevelopment || !initialIsProd;
  const initialMode = initialIsProd ? "production" : "development";
  const initialIsDevEnvironment =
    (isRun && initialIsDev && !isTest && !arch && (!isNative || isNativeLivereload)) ||
    (initialIsDev && isClientDevServe && !arch);

  // Bundled and livereload clients use different entries and plugins. Restoring
  // a web compilation's module graph for a native run can panic in Rspack.
  const cacheSide = arch || (isClient ? "client" : "server");
  const cacheOptions = {
    projectConfigPath, configPath, buildContext, outputDir,
    nativeMode: isNative && (isNativeLivereload ? 'livereload' : 'bundled'),
  };
  // Helpers need a cache strategy even before the user config resolves its mode.
  let cacheStrategy = createCacheStrategy(initialMode, cacheSide, cacheOptions);
  let swcConfigRule = createSwcConfig({
    isTypescriptEnabled,
    isReactEnabled,
    isJsxEnabled,
    isTsxEnabled,
    externalHelpers: enableSwcExternalHelpers,
    isDevEnvironment: initialIsDevEnvironment,
    isClient,
    isLegacy,
    isAngularEnabled,
  });
  Meteor.swcConfigOptions = swcConfigRule.options;

  // Expose Meteor's helpers to expand Rspack configs
  Meteor.compileWithMeteor = (deps) => compileWithMeteor(deps);
  Meteor.compileWithRspack = (deps, options = {}) =>
    compileWithRspack(deps, {
      options: mergeSplitOverlap(Meteor.swcConfigOptions, options),
    });
  Meteor.configureNativeAddonExternalization = (options = {}) =>
    configureNativeAddonExternalization(options);
  Meteor.setCache = (enabled) =>
    setCache(!!enabled, enabled === "memory" ? undefined : cacheStrategy);
  Meteor.splitVendorChunk = () => splitVendorChunk();
  Meteor.extendSwcConfig = (customSwcConfig) =>
    extendSwcConfig(
      mergeSplitOverlap(Meteor.swcConfigOptions, customSwcConfig)
    );
  Meteor.replaceSwcConfig = (customSwcConfig) =>
    replaceSwcConfig(customSwcConfig);
  Meteor.extendConfig = (...configs) => mergeSplitOverlap(...configs);
  Meteor.disablePlugins = (matchers) =>
    prepareMeteorRspackConfig({
      disablePlugins: matchers,
    });
  Meteor.enablePortableBuild = () => enablePortableBuild();
  Meteor.persistDevFiles = (matchers) => persistDevFiles(matchers);

  // Add HtmlRspackPlugin function to Meteor
  Meteor.HtmlRspackPlugin = (options = {}) => {
    return new HtmlRspackPlugin({
      inject: false,
      cache: true,
      filename: path.relative(clientOutputDir,
        path.resolve(projectDir, buildContext, outputDir, 'index.html')).replaceAll(path.sep, '/'),
      templateContent: `
          <head>
            <% for tag in htmlRspackPlugin.tags.headTags { %>
              <%= toHtml(tag) %>
            <% } %>
          </head>
          <body>
            <% for tag in htmlRspackPlugin.tags.bodyTags { %>
              <%= toHtml(tag) %>
            <% } %>
          </body>
        `,
      ...options,
    });
  };

  // First pass: resolve user/override configs early so mode overrides (e.g. "production")
  // are available before computing isProd/isDev and the rest of the build flags.
  // Skipped for Angular since it manages its own mode via the second pass.
  let { nextUserConfig, nextOverrideConfig } = isAngularEnabled
    ? {}
    : await loadUserAndOverrideConfig(projectConfigPath, Meteor, argv);

  // Determine the final mode with loaded configs
  const currentMode = getModeFromConfig(nextUserConfig, nextOverrideConfig);
  const isProd = currentMode
    ? currentMode === "production"
    : !!Meteor.isProduction;
  const isDev = currentMode
    ? currentMode === "development"
    : !!Meteor.isDevelopment || !isProd;
  const mode = isProd ? "production" : "development";
  const isPortableBuild = !!(
    nextUserConfig?.["meteor.enablePortableBuild"] ||
    nextOverrideConfig?.["meteor.enablePortableBuild"]
  );

  // Determine entry points
  const entryPath = Meteor.entryPath || "";

  // Determine output points
  const outputFilename = Meteor.outputFilename;

  cacheStrategy = createCacheStrategy(mode, cacheSide, cacheOptions);

  // Determine run point
  const runPath = Meteor.runPath || "";

  // Determine banner
  const bannerOutput = JSON.parse(
    Meteor.bannerOutput || process.env.RSPACK_BANNER || '""'
  );

  // Determine output directories
  const serverOutputDir = path.resolve(projectDir, "private");


  // Get Meteor ignore entries
  const meteorIgnoreEntries = getMeteorIgnoreEntries(projectDir);

  // Additional ignore entries
  const additionalEntries = [
    "**/.meteor/local/**",
    ...(isTest && isTestEager
      ? [`**/${buildContext}/**`, "**/.meteor/local/**", "node_modules/**"]
      : []),
  ];

  // Set default watch options
  const watchOptions = {
    ignored: [
      ...createIgnoreGlobConfig([...meteorIgnoreEntries, ...additionalEntries]),
      ...['dist', ...JSON.parse(process.env.RSPACK_NATIVE_PROJECT_DIRS || '[]')].map(dir =>
        // Watchpack treats strings as globs, even the literal app directory.
        path.resolve(projectDir, dir).split(path.sep).join('/')
          .replace(/[?*{}[\]]/g, char => '\\x' + char.charCodeAt(0).toString(16))
      ),
    ],
  };

  if (Meteor.isVerbose) {
    console.log("[i] Rspack mode:", mode);
    console.log("[i] Meteor flags:", Meteor);
  }

  const isDevEnvironment =
    (isRun && isDev && !isTest && !arch && (!isNative || isNativeLivereload)) ||
    (isDev && isClientDevServe && !arch);
  if (Meteor.isDebug || Meteor.isVerbose) {
    console.log("[i] Rspack serve flags:", {
      isNative,
      nativeMode,
      isNativeLivereload,
      isRspackServe,
      isClientDevServe,
      isDevEnvironment,
    });
  }
  swcConfigRule = createSwcConfig({
    isTypescriptEnabled,
    isReactEnabled,
    isJsxEnabled,
    isTsxEnabled,
    externalHelpers: enableSwcExternalHelpers,
    isDevEnvironment,
    isClient,
    isLegacy,
    isAngularEnabled,
  });
  Meteor.swcConfigOptions = swcConfigRule.options;

  const externals = [
    /^meteor\/.*/,
    ...(isReactEnabled ? [/^react$/, /^react-dom$/] : []),
  ];
  const fallback = {
    ...(isClient && makeWebNodeBuiltinsAlias()),
  };
  const extensions = [
    ".ts",
    ".tsx",
    ".mts",
    ".cts",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".json",
    ".wasm",
  ];
  const extraRules = [];

  const reactRefreshModule = isReactEnabled
    ? safeRequire("@rspack/plugin-react-refresh")
    : null;
  const ReactRefreshRspackPlugin =
    reactRefreshModule?.ReactRefreshRspackPlugin || reactRefreshModule;

  const blazeTemplatesPlugin = Meteor.isBlazeEnabled && isClient
    ? new BlazeTemplatesPlugin({
        projectDir,
        filePath: path.join(buildContext, path.dirname(runPath), 'client-blaze.js'),
      })
    : null;
  const requireExternalsPlugin = new RequireExternalsPlugin({
    filePath: path.join(buildContext, runPath),
    ...(Meteor.isBlazeEnabled && {
      ...(!blazeTemplatesPlugin && {
        externals: /\.html$/,
        isEagerImport: (module) => module.endsWith(".html"),
      }),
      lastImports: [
        ...(blazeTemplatesPlugin ? ['./client-blaze.js'] : []),
        ...(isProd || arch || (isTest && isClient) || (isClient && isNative && !isNativeLivereload) ? [`./${outputFilename}`] : []),
      ],
    }),
    enableGlobalPolyfill: isDevEnvironment && !isServer,
  });

  // Handle assets
  const assetExternalsPlugin = new AssetExternalsPlugin();
  const assetModuleFilename = (_fileInfo) => {
    const filename = _fileInfo.filename;
    const isPublic = filename.startsWith("/") || filename.startsWith("public");
    if (isPublic) return `[name][ext][query]`;
    return `${isClient ? clientAssetContext : assetsContext}/[hash][ext][query]`;
  };

  const rsdoctorModule = isBundleVisualizerEnabled
    ? safeRequire("@rsdoctor/rspack-plugin")
    : null;
  const doctorPluginConfig =
    isRun && isBundleVisualizerEnabled && rsdoctorModule?.RsdoctorRspackPlugin
      ? [
          new rsdoctorModule.RsdoctorRspackPlugin({
            port: isClient
              ? parseInt(Meteor.rsdoctorClientPort || "8888", 10)
              : parseInt(Meteor.rsdoctorServerPort || "8889", 10),
          }),
        ]
      : [];
  const bannerPluginConfig = !isBuild
    ? [
        new BannerPlugin({
          banner: bannerOutput,
          entryOnly: true,
        }),
      ]
    : [];
  // Not supported in Meteor yet (Rspack 1.7+ is enabled by default)
  const lazyCompilationConfig = { lazyCompilation: false };
  const shouldLogVerbose = isProfile || isVerbose;
  const loggingConfig = shouldLogVerbose
    ? {}
    : { stats: "errors-warnings", infrastructureLogging: { level: "warn" } };

  const clientEntry =
    arch && !(isTest && isTestEager) ? path.resolve(projectDir, buildContext, entryPath) :
    isClient && isTest && isTestEager && isTestFullApp
      ? generateEagerTestFile({
          isAppTest: true,
          projectDir,
          buildContext,
          ignoreEntries: ["**/server/**"],
          meteorIgnoreEntries,
          prefix: arch || "client",
          extraEntry: path.resolve(process.cwd(), Meteor.mainClientEntry),
          globalImportPath: path.resolve(projectDir, buildContext, entryPath),
        })
      : isClient && isTest && isTestEager
      ? generateEagerTestFile({
          isAppTest: false,
          isClient: true,
          projectDir,
          buildContext,
          ignoreEntries: ["**/server/**"],
          meteorIgnoreEntries,
          prefix: arch || "client",
          globalImportPath: path.resolve(projectDir, buildContext, entryPath),
        })
      : isClient && isTest && testEntry
      ? path.resolve(process.cwd(), testEntry)
      : path.resolve(process.cwd(), buildContext, entryPath);
  const clientNameConfig = `[${(isTest && "test-") || ""}${arch || 'client'}-rspack]`;

  // Default onListening provided by meteor-rspack. Kept as a named
  // reference so we can detect a user-supplied override after merge
  // and compose (run default first, then user's).
  const meteorDefaultOnListening = function (devServer) {
    if (!devServer) return;
    const { host, port } = devServer.options;
    const protocol =
      devServer.options.server?.type === "https" ? "https" : "http";
    const devServerUrl = `${protocol}://${host || "localhost"}:${port}`;
    outputMeteorRspack({ devServerUrl });

    // Windows-only: webpack-dev-server tracks accepted sockets
    // but doesn't attach 'error'. On Windows, teardown of a
    // closed proxy connection sends RST, producing an unhandled
    // ECONNRESET that crashes the dev server. Unix peers send
    // FIN and never hit this.
    if (process.platform === "win32") {
      const server = devServer.server;
      if (!server || server.__meteorRspackErrorGuard) return;
      server.__meteorRspackErrorGuard = true;

      server.on("connection", (socket) => {
        if (!socket || socket.__meteorRspackGuarded) return;
        socket.__meteorRspackGuarded = true;
        socket.on("error", (err) => {
          if (err && err.code === "ECONNRESET") return;
          console.warn(
            `[meteor-rspack] dev server socket error: ${
              err && (err.code || err.message)
            }`
          );
        });
      });
    }
  };

  // Base client config
  let clientConfig = {
    name: clientNameConfig,
    target: isLegacy ? ["web", "es5"] : "web",
    mode,
    entry: clientEntry,
    output: {
      path: clientOutputDir,
      filename: (_module) => {
        const chunkName = _module.chunk?.name;
        const isMainChunk = !chunkName || chunkName === "main";
        const chunkSuffix = `${clientChunkPrefix}[id]${
          isProd ? ".[chunkhash]" : ""
        }.js`;
        if (isDevEnvironment) {
          if (isMainChunk) return outputFilename;
          return chunkSuffix;
        }
        if (isMainChunk) return path.relative(clientOutputDir,
          path.resolve(projectDir, buildContext, outputPath)).replaceAll(path.sep, '/');
        return chunkSuffix;
      },
      library: { type: "commonjs2" },
      publicPath: clientOutputContext ? `/${clientOutputContext}/` : "/",
      chunkFilename: `${clientChunkPrefix}[id]${isProd ? ".[chunkhash]" : ""}.js`,
      assetModuleFilename,
      cssFilename: `${clientChunkPrefix}[name]${
        isProd ? ".[contenthash]" : ""
      }.css`,
      cssChunkFilename: `${clientChunkPrefix}[id]${
        isProd ? ".[contenthash]" : ""
      }.css`,
      ...(isProd && { clean: clientOutputContext ? true : {
        keep: keepOutsideContexts(clientOutputDir, [assetsContext, chunksContext]),
      } }),
    },
    optimization: {
      usedExports: true,
      splitChunks: { chunks: "async" },
    },
    module: {
      rules: [
        swcConfigRule,
        ...(blazeTemplatesPlugin
          ? [
              {
                test: /\.html$/i,
                loader: require.resolve('./loaders/blaze-template.js'),
                options: {
                  projectDir,
                  bridgeModuleId: blazeTemplatesPlugin.moduleId,
                },
                sideEffects: true,
              },
            ]
          : []),
        { test: /\.css$/, type: "css/auto" },
        ...extraRules,
      ],
      parser: {
        javascript: {
          // Relax Rspack 2.0 strict ESM linking; SWC-stripped TS type re-exports otherwise fail the build.
          exportsPresence: "warn",
        },
      },
    },
    resolve: {
      extensions,
      fallback,
      roots: [path.resolve(projectDir)],
    },
    externals,
    externalsType: "commonjs2",
    plugins: [
      ...[
        ...(isReactEnabled && ReactRefreshRspackPlugin && isDevEnvironment
          ? [new ReactRefreshRspackPlugin()]
          : []),
        blazeTemplatesPlugin,
        requireExternalsPlugin,
        assetExternalsPlugin,
      ].filter(Boolean),
      new DefinePlugin({
        "Meteor.isClient": JSON.stringify(true),
        "Meteor.isServer": JSON.stringify(false),
        "Meteor.isTest": JSON.stringify(isTestLike && !isTestFullApp),
        "Meteor.isAppTest": JSON.stringify(isTestLike && isTestFullApp),
        ...(!isPortableBuild && {
          "Meteor.isDevelopment": JSON.stringify(isDev),
          "Meteor.isProduction": JSON.stringify(isProd),
        }),
      }),
      ...bannerPluginConfig,
      Meteor.HtmlRspackPlugin(),
      ...doctorPluginConfig,
      new NormalModuleReplacementPlugin(/^node:(.*)$/, (res) => {
        res.request = res.request.replace(/^node:/, "");
      }),
    ],
    watchOptions,
    devtool:
      isDevEnvironment || isNative || isTest
        ? "source-map"
        : "hidden-source-map",
    ...(isDevEnvironment && {
      devServer: {
        ...createRemoteDevServerConfig(isNativeLivereload),
        static: { directory: clientOutputDir, publicPath: "/__rspack__/" },
        hot: true,
        liveReload: true,
        // Meteor must finish recompiling the template bridge before reloading
        // the page. BlazeTemplatesPlugin invalidates it on JS-only rebuilds too.
        ...(Meteor.isBlazeEnabled && { hot: false, liveReload: false }),
        port: devServerPort,
        devMiddleware: {
          writeToDisk: createPersistCallback({
            once: ["sw.js"],
            always: [".html"],
          }),
        },
        onListening: meteorDefaultOnListening,
      },
    }),
    ...cacheStrategy,
    ...lazyCompilationConfig,
    ...loggingConfig,
  };

  const serverEntry =
    isServer && isTest && isTestEager && isTestFullApp
      ? generateEagerTestFile({
          isAppTest: true,
          projectDir,
          buildContext,
          ignoreEntries: ["**/client/**"],
          meteorIgnoreEntries,
          prefix: "server",
          globalImportPath: path.resolve(projectDir, buildContext, entryPath),
        })
      : isServer && isTest && isTestEager
      ? generateEagerTestFile({
          isAppTest: false,
          projectDir,
          buildContext,
          ignoreEntries: ["**/client/**"],
          meteorIgnoreEntries,
          prefix: "server",
          globalImportPath: path.resolve(projectDir, buildContext, entryPath),
        })
      : isServer && isTest && testEntry
      ? path.resolve(process.cwd(), testEntry)
      : path.resolve(projectDir, buildContext, entryPath);
  const serverNameConfig = `[${(isTest && "test-") || ""}server-rspack]`;
  // Base server config
  let serverConfig = {
    name: serverNameConfig,
    target: "node",
    mode,
    entry: serverEntry,
    output: {
      path: serverOutputDir,
      filename: () => `../${buildContext}/${outputPath}`,
      library: { type: "commonjs2" },
      chunkFilename: `${chunksContext}/[id]${isProd ? ".[chunkhash]" : ""}.js`,
      assetModuleFilename,
      ...(isProd && { clean: {
        keep: keepOutsideContexts(serverOutputDir, [assetsContext, chunksContext]),
      } }),
    },
    optimization: {
      usedExports: true,
      splitChunks: false,
      runtimeChunk: false,
    },
    module: {
      rules: [
        swcConfigRule,
        // Mirror the client rule: ignore .html so rspack doesn't try to
        // parse them as JavaScript. Meteor's template compiler handles
        // .html files separately, and RequireExternalsPlugin below wires
        // the imports to Meteor's module system.
        ...(Meteor.isBlazeEnabled
          ? [
              {
                test: /\.html$/i,
                loader: require.resolve("ignore-loader"),
              },
            ]
          : []),
        ...extraRules,
      ],
      parser: {
        javascript: {
          // Dynamic imports on the server are treated as bundled in the same chunk
          dynamicImportMode: "eager",
          // Relax Rspack 2.0 strict ESM linking; SWC-stripped TS type re-exports otherwise fail the build.
          exportsPresence: "warn",
        },
      },
    },
    resolve: {
      extensions,
      modules: ["node_modules", path.resolve(projectDir)],
      conditionNames: ["import", "require", "node", "default"],
      roots: [path.resolve(projectDir)],
    },
    externals,
    externalsType: "commonjs2",
    externalsPresets: { node: true },
    plugins: [
      new DefinePlugin(
        isTest && (isTestModule || isTestEager)
          ? {
              "Meteor.isTest": JSON.stringify(isTest && !isTestFullApp),
              "Meteor.isAppTest": JSON.stringify(isTest && isTestFullApp),
              ...(!isPortableBuild && {
                "Meteor.isDevelopment": JSON.stringify(isDev),
              }),
            }
          : {
              "Meteor.isClient": JSON.stringify(false),
              "Meteor.isServer": JSON.stringify(true),
              "Meteor.isTest": JSON.stringify(isTestLike && !isTestFullApp),
              "Meteor.isAppTest": JSON.stringify(isTestLike && isTestFullApp),
              ...(!isPortableBuild && {
                "Meteor.isDevelopment": JSON.stringify(isDev),
                "Meteor.isProduction": JSON.stringify(isProd),
              }),
            }
      ),
      ...bannerPluginConfig,
      requireExternalsPlugin,
      assetExternalsPlugin,
      ...doctorPluginConfig,
    ],
    watchOptions,
    devtool:
      isDevEnvironment || isNative || isTest
        ? "source-map"
        : "hidden-source-map",
    // Apply the persistent cache to production builds too (the client
    // config always has it); previously `meteor build` recompiled the
    // entire server bundle cold every time. Eager server test builds are
    // still excluded, since their generated entry changes on every run.
    // See meteor/meteor#14568.
    ...(!(isTest && isTestEager) && cacheStrategy),
    ...lazyCompilationConfig,
    ...loggingConfig,
  };

  // Establish Angular overrides to ensure proper integration
  const angularExpandConfig = isAngularEnabled
    ? {
        mode: isProd ? "production" : "development",
        devServer: { port: devServerPort },
        stats: { preset: "normal" },
        infrastructureLogging: { level: "info" },
        ...(isProd &&
          isClient && {
            output: {
              // Nx Angular config emits ESM chunks in production by default.
              // Meteor serves and minifies classic browser bundles here.
              module: false,
              scriptType: false,
              chunkFormat: "array-push",
              chunkLoading: "jsonp",
              workerChunkLoading: "import-scripts",
            },
          }),
      }
    : {};

  // Establish test client overrides to ensure proper running
  const testClientExpandConfig =
    isTest && isClient
      ? {
          module: {
            parser: {
              javascript: {
                dynamicImportMode: "eager",
                dynamicImportPrefetch: true,
                dynamicImportPreload: true,
              },
            },
          },
          optimization: {
            splitChunks: false,
          },
          ...createTestClientNodePolyfillConfig(),
        }
      : {};

  // Second pass: re-run only when a mode override was detected, so the user config
  // can depend on fully-computed Meteor flags and helpers (swcConfigOptions, buildOutputDir, etc.).
  if (nextUserConfig?.mode || nextOverrideConfig?.mode || isAngularEnabled) {
    ({ nextUserConfig, nextOverrideConfig } = await loadUserAndOverrideConfig(
      projectConfigPath,
      Meteor,
      argv
    ));
  }

  const nativeAddonExternalization =
    consumeNativeAddonExternalizationConfig(
      nextUserConfig,
      nextOverrideConfig
    );
  if (isServer && !nativeAddonExternalization.enabled) {
    externals.push(/^bcrypt$/);
  }

  let statsOverrided = false;
  let config = isClient ? clientConfig : serverConfig;
  if (nextUserConfig) {
    config = mergeSplitOverlap(config, nextUserConfig);
    if (nextUserConfig.stats != null) {
      statsOverrided = true;
    }
  }

  config = mergeSplitOverlap(config, angularExpandConfig);
  config = mergeSplitOverlap(config, testClientExpandConfig);

  if (nextOverrideConfig) {
    config = mergeSplitOverlap(config, nextOverrideConfig);
    if (nextOverrideConfig.stats != null) {
      statsOverrided = true;
    }
  }

  if (isServer && nativeAddonExternalization.enabled) {
    config.externals = [].concat(config.externals || [], createNativeAddonExternals({
      bundleDir: Meteor.buildOutputDir,
      forceBundle: nativeAddonExternalization.forceBundle,
      onExternalized: (pkgName) => {
        if (isVerbose) {
          console.log(`[i] Externalized native addon package: ${pkgName}`);
        }
      },
    }));
  }

  // Set a marker only for the public path supplied by this adapter. In
  // particular, an explicit "/" can be a route shared across applications.
  if (isClient && ![nextUserConfig, nextOverrideConfig].some(
    cfg => cfg?.output && Object.hasOwn(cfg.output, 'publicPath')
  )) {
    config.plugins = [...(config.plugins || []), new DefinePlugin({
      __meteor_rspack_default_public_path__: JSON.stringify(config.output.publicPath),
    })];
  }

  // If the user or an override replaced devServer.onListening, compose
  // so our default runs first (attaches the Windows socket guard and
  // reports the dev server URL) and the user's hook runs second.
  if (isClient && config.devServer) {
    const finalOnListening = config.devServer.onListening;
    if (
      typeof finalOnListening === "function" &&
      finalOnListening !== meteorDefaultOnListening
    ) {
      const userOnListening = finalOnListening;
      config.devServer.onListening = function (devServer) {
        meteorDefaultOnListening(devServer);
        userOnListening(devServer);
      };
    }
  }

  const shouldDisablePlugins = config?.disablePlugins != null;
  if (shouldDisablePlugins) {
    config = disablePlugins(config, config.disablePlugins);
    delete config.disablePlugins;
  }

  delete config["meteor.enablePortableBuild"];

  if (Meteor.isVerbose) {
    console.log("Config:", inspect(config, { depth: null, colors: true }));
  }

  // Check if lazyCompilation is enabled and warn the user
  if (
    config.lazyCompilation === true ||
    typeof config.lazyCompilation === "object"
  ) {
    console.warn(
      "\n⚠️  Warning: lazyCompilation may not work correctly in the current Meteor-Rspack integration.\n" +
        "   This feature will be evaluated for support in future Meteor versions.\n" +
        "   If you encounter any issues, please disable it in your rspack config.\n"
    );
  }

  // Add MeteorRspackOutputPlugin as the last plugin to output compilation info
  const trackServerOutput = createOutputTracker();
  const meteorRspackOutputPlugin = new MeteorRspackOutputPlugin({
    getData: (stats, { isRebuild, compilationCount, compiler }) => {
      const generatedAppPaths = [
        path.join('.meteor', 'local'),
        path.join('.meteor', 'types'),
        buildContext,
      ];
      const changedFiles = [
        ...(compiler?.modifiedFiles || []),
        ...(compiler?.removedFiles || []),
      ];
      const hasAppSourceChanges =
        changedFiles.length === 0 ||
        changedFiles.some(file => {
          const relativePath = path.relative(projectDir, file);
          return !generatedAppPaths.some(generatedPath =>
            relativePath === generatedPath ||
            relativePath.startsWith(`${generatedPath}${path.sep}`)
          );
        });

      return {
        name: config.name,
        mode: config.mode,
        hasErrors: stats.hasErrors(),
        hasWarnings: stats.hasWarnings(),
        hasAppSourceChanges,
        // Use output changes to decide development server restarts. Production,
        // test, native, and client compilations keep Rspack's original hash.
        // Include failed emissions in the version so recovery still restarts
        // if the output changed before the errors were cleared.
        hash: isServer && isDevEnvironment
          ? trackServerOutput(stats)
          : stats.hash,
        timestamp: Date.now(),
        statsOverrided,
        compilationCount,
        isRebuild,
        ...(!isRebuild && compiler && {
          delegatedExtensions: extractDelegatedExtensions(stats, compiler),
          delegatedFiles: extractDelegatedFiles(stats, compiler),
        }),
      };
    },
  });

  config.plugins = [
    meteorRspackOutputPlugin,
    ...(config.plugins || []),
    new AppDirectoryPlugin({ projectDir, isClient }),
  ];

  return [config];
}

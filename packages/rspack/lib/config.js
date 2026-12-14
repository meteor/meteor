/**
 * @module config
 * @description Functions for configuring Meteor for Rspack
 */
import { sync as globSync } from 'glob';
import path from 'path';
import fs from 'fs';

const { logInfo } = require('meteor/tools-core/lib/log');
const {
  getMeteorAppFilesAndFolders,
  setMeteorAppIgnore,
  setMeteorAppEntrypoints,
  setMeteorAppCustomScriptUrl,
  isMeteorAppDevelopment,
  isMeteorAppRun,
  isMeteorAppBuild,
  isMeteorAppNative,
  isMeteorAppNativeLivereload,
  isMeteorAppDebug,
  isMeteorAppTest,
  isMeteorAppTestFullApp,
  isMeteorAppConfigModernVerbose,
  isMeteorBlazeProject,
  isMeteorLessProject,
  isMeteorScssProject,
  getMeteorEnvPackageDirs,
  getMeteorAppConfig,
  getMeteorAppEntrypoints,
  getMeteorAppDir,
} = require('meteor/tools-core/lib/meteor');
const { buildUnignorePatterns } = require('meteor/tools-core/lib/ignore');

import { getInitialEntrypoints } from './build-context';
import { getRspackFileExtensionsToIgnore } from './file-extensions';
import { getClientArchitectureEntries, getDefaultClientScriptArchitectures } from './architectures';

const { ensureModuleFilesExist, getBuildFilePath } = require('./build-context');
const {
  RSPACK_BUILD_CONTEXT,
  getRspackChunksContext,
  FILE_ROLE,
} = require('./constants');

/**
 * Checks if entries exist in .meteorignore file
 * @param {string[]} entries - Entries to check
 * @returns {Object} Results with entry keys and boolean values
 */
function checkMeteorIgnoreExactEntries(entries) {
  const meteorIgnorePath = path.join(getMeteorAppDir(), '.meteorignore');
  const results = {};

  // Initialize results object with false for each entry
  entries.forEach(entry => {
    results[entry] = false;
  });

  // Check if .meteorignore file exists
  if (!fs.existsSync(meteorIgnorePath)) {
    return results;
  }

  // Read the .meteorignore file
  try {
    const content = fs.readFileSync(meteorIgnorePath, 'utf8');
    const lines = content.split('\n');

    // Check each line against all entries
    lines.forEach(line => {
      // Skip empty lines and comments
      if (!line.trim() || line.trim().startsWith('#')) {
        return;
      }

      const trimmedLine = line.trim();

      // Check for exact matches
      entries.forEach(entry => {
        if (trimmedLine === entry) {
          results[entry] = true;
        }
      });
    });
  } catch (error) {
    // If there's an error reading the file, return the initialized results
  }

  return results;
}

/**
 * Gets the bounded list of extensions owned by the default Rspack integration.
 * This path is needed when Meteor compiler inputs prevent ignoring entire app
 * directories. Optional loader formats stay visible to Meteor and can be
 * delegated after Rspack's first compilation.
 * @returns {string[]} Array of file extensions to ignore
 */
function getFileExtensionsToIgnore() {
  if (
    !isMeteorBlazeProject() &&
    !isMeteorLessProject() &&
    !isMeteorScssProject()
  ) {
    return [];
  }

  return getRspackFileExtensionsToIgnore();
}

/**
 * Configures Meteor settings for Rspack
 * Sets up file ignores, entry points, and custom script URL
 * Creates necessary module files and writes content to them
 * @returns {void}
 */
export function configureMeteorForRspack() {
  const meteorAppConfig = getMeteorAppConfig();
  const initialEntrypoints = getInitialEntrypoints();
  const isTest = isMeteorAppTest();
  const isTestFullApp = isMeteorAppTestFullApp();

  // Ignore node_modules to prevent Meteor from processing them
  const projectRootFilesAndFolders = getMeteorAppFilesAndFolders({
    recursive: false,
  });

  const initialEntrypointContexts = [
    initialEntrypoints.mainClient,
    initialEntrypoints.mainServer,
    ...getClientArchitectureEntries().map(entry => entry.entryFile),
  ]
    .filter(Boolean)
    .map(entrypoint => path.dirname(entrypoint));
  const includedDirs = ['public', 'private', '.meteor', RSPACK_BUILD_CONTEXT];
  const ignoredDirs = projectRootFilesAndFolders.directories.filter(
    dir => !includedDirs.includes(dir),
  );

  const envPackageDirs = getMeteorEnvPackageDirs().map(
    dir => path.normalize(dir)?.split(path.sep)?.filter(Boolean)?.[0],
  );
  let extraFoldersToIgnore = [
    ...ignoredDirs
      .filter(
        dir =>
          ![
            'public',
            'private',
            '.meteor',
            'packages',
            ...envPackageDirs,
            RSPACK_BUILD_CONTEXT,
          ].includes(dir),
      )
      .map(dir => `${dir}/**`),
  ];
  let extraFilesToIgnore = [];

  // Get extensions to ignore based on project type
  const extensionsToIgnore = getFileExtensionsToIgnore();
  // If we have extensions to ignore, apply them to the ignored directories
  if (extensionsToIgnore.length > 0) {
    extraFilesToIgnore = ignoredDirs.flatMap(dir =>
      extensionsToIgnore.map(ext => `${dir}/**/*${ext}`),
    );
    extraFoldersToIgnore = [];
  }

  // Skip CSS/HTML files in entrypoint contexts
  extraFilesToIgnore = [
    ...extraFilesToIgnore,
    ...initialEntrypointContexts.flatMap(entrypoint => {
      const cssPattern = `${entrypoint}/*.css`;
      const htmlPattern = `${entrypoint}/*.html`;

      const cssFiles = globSync(cssPattern);
      const htmlFiles = globSync(htmlPattern);

      const entriesToCheck = [
        cssPattern,
        htmlPattern,
        ...cssFiles,
        ...htmlFiles
      ];

      const entryResults = checkMeteorIgnoreExactEntries(entriesToCheck);
      const hasMatchingCssPattern = entryResults[cssPattern];
      const hasMatchingHtmlPattern = entryResults[htmlPattern];
      const hasAnyCssFileInMeteorIgnore = cssFiles.some(file => entryResults[file]);
      const hasAnyHtmlFileInMeteorIgnore = htmlFiles.some(file => entryResults[file]);

      const result = [];

      // Handle HTML files
      if (hasAnyHtmlFileInMeteorIgnore) {
        // Add individual HTML files that are not in meteorignore
        htmlFiles.forEach(file => {
          if (!entryResults[file]) {
            result.push(`!${file}`);
          }
        });
      } else if (!hasMatchingHtmlPattern) {
        // Skip HTML pattern if not in meteorignore
        result.push(`!${htmlPattern}`);
      }

      // Handle CSS files
      if (hasAnyCssFileInMeteorIgnore) {
        // Add individual CSS files that are not in meteorignore
        cssFiles.forEach(file => {
          if (!entryResults[file]) {
            result.push(`!${file}`);
          }
        });
      } else if (!hasMatchingCssPattern) {
        // Skip CSS pattern if not in meteorignore
        result.push(`!${cssPattern}`);
      }

      return result;
    }),
  ];

  const normalTestIgnorePath = `${RSPACK_BUILD_CONTEXT}/${path.dirname(
    getBuildFilePath({
      isTest: true,
    }),
  )}*/**`;
  const fullAppTestIgnorePath = `${RSPACK_BUILD_CONTEXT}/${path.dirname(
    getBuildFilePath({
      isTest: true,
      isTestFullApp: true,
    }),
  )}*/**`;
  const testIgnorePaths = isTest
    ? [isTestFullApp ? normalTestIgnorePath : fullAppTestIgnorePath]
    : [normalTestIgnorePath, fullAppTestIgnorePath];
  const mainIgnorePaths = [
    { isDevelopment: true },
    { isProduction: true },
  ].flatMap(env => {
    const context = `${RSPACK_BUILD_CONTEXT}/${path.dirname(
      getBuildFilePath({ isMain: true, ...env }),
    )}*`;
    if (!!env.isDevelopment !== isMeteorAppDevelopment()) {
      return [`${context}/**`];
    }
    // Tests generate their own HTML, but normal tests still validate the main
    // module paths. Keep those modules while excluding stale main-build HTML.
    return isTest ? [`${context}/**/*.html`] : [];
  });
  const foldersToIgnore = [
    // Cross-process isolation: a single app directory can host several Meteor
    // instances at once (a dev server, a `meteor test` daemon, an E2E run),
    // each with its own RSPACK_BUILD_CONTEXT (_build, _build-daemon,
    // _build-local-upstream-3.5.2, ...). Ignore every build context here, then
    // re-include only our own below; otherwise each instance watches the
    // others' output writes and treats them as source edits, looping on
    // spurious "Client modified -- refreshing" rebuilds.
    '/_build',
    '/_build-*',
    `!/${RSPACK_BUILD_CONTEXT}`,
    `!/${RSPACK_BUILD_CONTEXT}/**`,
    // Capacitor shares this build root, but its copied web app is not source.
    // Re-exclude it after opening the root for Rspack's generated modules:
    // the entrypoint-scoped rules take precedence over Capacitor's ignores.
    `${process.env.CAPACITOR_BUILD_CONTEXT || RSPACK_BUILD_CONTEXT}/native-dev`,
    `${process.env.CAPACITOR_BUILD_CONTEXT || RSPACK_BUILD_CONTEXT}/native-prod`,
    process.env.METEOR_CAPACITOR_WEB_DIR,
    ...testIgnorePaths,
    ...mainIgnorePaths,
    '**/node_modules/**',
    ...extraFoldersToIgnore,
  ].filter(Boolean);
  // Provider-owned compiler inputs must remain visible to Isobuild even when
  // Rspack owns the JavaScript entrypoints, including on server-only builds.
  const rootFilesToKeep = new Set([
    'package.json',
    '.meteorignore',
    'tsconfig.json',
    'postcss.config.js',
    'scss-config.json',
    ...(Plugin.getToolExtensions?.() || []).flatMap(extension => extension.appRootFiles || []),
  ]);
  const rootFilesToIgnore = projectRootFilesAndFolders.files.filter(file => !rootFilesToKeep.has(file));
  const rspackOutputFilesToIgnore =
    isMeteorAppDevelopment() && isMeteorAppRun() &&
    (!isMeteorAppNative() || isMeteorAppNativeLivereload())
      ? [
          `${RSPACK_BUILD_CONTEXT}/**/*-rspack.js`,
          `${RSPACK_BUILD_CONTEXT}/**/*-rspack.js.map`,
          `${RSPACK_BUILD_CONTEXT}/**/*-rspack.cjs`,
          `${RSPACK_BUILD_CONTEXT}/**/*-rspack.cjs.map`,
        ]
      : [];
  const filesToIgnore = [
    ...rootFilesToIgnore,
    ...extraFilesToIgnore,
    ...rspackOutputFilesToIgnore,
  ];
  const unignoredFilesAndFolders = buildUnignorePatterns(
    meteorAppConfig?.modules || [],
    { skipLevel: 1 },
  );
  const meteorAppIgnores = `${foldersToIgnore.join(' ')} ${filesToIgnore.join(
    ' ',
  )} ${unignoredFilesAndFolders.join(' ')}`.trim();

  if (isMeteorAppDebug() || isMeteorAppConfigModernVerbose()) {
    logInfo(`[i] Meteor app ignores: ${meteorAppIgnores}`);
  }

  const env = isMeteorAppDevelopment()
    ? { isDevelopment: true }
    : { isProduction: true };
  const commandRole = isMeteorAppRun()
    ? { role: FILE_ROLE.run }
    : isMeteorAppBuild()
    ? { role: FILE_ROLE.build }
    : { role: FILE_ROLE.run };
  const mainClientModule = getBuildFilePath({
    isMain: true,
    ...env,
    ...commandRole,
    isClient: true,
  });
  const mainServerModule = getBuildFilePath({
    isMain: true,
    ...env,
    ...commandRole,
    isServer: true,
  });
  const isTestEager =
    initialEntrypoints.testModule == null &&
    initialEntrypoints.testClient == null &&
    initialEntrypoints.testServer == null;
  const isTestModule = initialEntrypoints.testModule != null || isTestEager;
  const testClientModule = getBuildFilePath({
    isTest: true,
    isTestFullApp,
    ...env,
    ...commandRole,
    isTestModule,
    isClient: true,
  });
  const testServerModule = getBuildFilePath({
    isTest: true,
    isTestFullApp,
    ...env,
    ...commandRole,
    isTestModule,
    isServer: true,
  });

  let appEntrypoints = {
    mainClient: `${RSPACK_BUILD_CONTEXT}/${mainClientModule}`,
    mainServer: `${RSPACK_BUILD_CONTEXT}/${mainServerModule}`,
    ...((isTestModule && {
      testClient: `${RSPACK_BUILD_CONTEXT}/${testClientModule}`,
      testServer: `${RSPACK_BUILD_CONTEXT}/${testServerModule}`,
    }) || {
      testClient: `${RSPACK_BUILD_CONTEXT}/${testClientModule}`,
      testServer: `${RSPACK_BUILD_CONTEXT}/${testServerModule}`,
    }),
  };
  if (isTestFullApp) {
    appEntrypoints = {
      ...appEntrypoints,
      mainClient: `${RSPACK_BUILD_CONTEXT}/${testClientModule}`,
      mainServer: `${RSPACK_BUILD_CONTEXT}/${testServerModule}`,
    };
  }
  const architectureEntries = getClientArchitectureEntries();
  const architectureModules = Object.fromEntries(architectureEntries.map(entry => [
    entry.arch,
    `${RSPACK_BUILD_CONTEXT}/${getBuildFilePath({ ...env, ...entry, ...commandRole })}`,
  ]));
  const replacements = {
    ...appEntrypoints,
    ...(isTest
      ? {
        testModule: architectureModules,
        // Meteor validates mainModule even for standalone tests, which exclude
        // the app's original sources. Disable those main entries; full-app
        // tests instead use wrappers containing both application and test code.
        mainModule: isTestFullApp ? architectureModules : Object.fromEntries([
          ...getClientArchitectureEntries({ isTest: false }),
          ...architectureEntries,
        ].map(({ arch }) => [arch, false])),
      }
      : { mainModule: architectureModules }),
  };
  // Generated files must stay out of architectures with their own entrypoint.
  // Only the architectures using our replacement entries re-include them and
  // exclude the sources compiled by Rspack.
  setMeteorAppIgnore(`/_build /_build-* /${RSPACK_BUILD_CONTEXT}`, { root: true });
  setMeteorAppIgnore(meteorAppIgnores, {
    root: true,
    entrypoints: Object.values(appEntrypoints),
  });

  // Only expose the selected architecture's generated files to Meteor. Exclude
  // every mode so stale HTML from a previous run cannot add another arch's CSS.
  const architectureDirectories = architectureEntries.map(entry =>
    `${RSPACK_BUILD_CONTEXT}/*-${entry.arch.replaceAll('.', '-')}`
  );
  if (architectureDirectories.length) {
    setMeteorAppIgnore(architectureDirectories.map(dir => `/${dir}`).join(' '), {
      root: true,
      entrypoints: Object.values(appEntrypoints),
    });
  }
  for (const entry of architectureEntries) {
    const modulePath = architectureModules[entry.arch];
    const directory = path.dirname(modulePath);
    setMeteorAppIgnore([
      meteorAppIgnores,
      `/${RSPACK_BUILD_CONTEXT}/**`,
      `!/${directory}`,
      `!/${directory}/**`,
    ].join(' '), { root: true, entrypoints: [modulePath] });
  }

  // Set entry points in environment variables if they exist
  setMeteorAppEntrypoints(replacements);

  if (isMeteorAppDebug() || isMeteorAppConfigModernVerbose()) {
    logInfo(`[i] App entrypoints: ${JSON.stringify(appEntrypoints, null, 2)}`);
  }

  // Ensure module files exist
  ensureModuleFilesExist();

  // Write content to module files
  if (
    isMeteorAppRun() &&
    isMeteorAppDevelopment() &&
    (!isMeteorAppNative() || isMeteorAppNativeLivereload())
  ) {
    const clientOutputPrefix = architectureEntries.length
      ? `${getRspackChunksContext(false, false, 'client')}/` : '';
    const customScriptUrl = `/__rspack__/${clientOutputPrefix}${getBuildFilePath({
      ...env,
      isMain: true,
      isClient: true,
      role: FILE_ROLE.output,
      onlyFilename: true,
    })}`;
    setMeteorAppCustomScriptUrl(customScriptUrl, {
      archs: getDefaultClientScriptArchitectures(),
    });

    if (isMeteorAppDebug() || isMeteorAppConfigModernVerbose()) {
      logInfo(`[i] App custom script: ${customScriptUrl}`);
    }
  }
}

/**
 * Applies delegated extension ignore patterns for entry folder files.
 * Called after rspack's first compilation reports which extensions it handles.
 * Since Meteor awaits rspack compilation before scanning files, these patterns
 * are in place before Meteor processes any application files.
 *
 * Uses gitignore semantics: a later positive pattern (client/*.css) overrides
 * an earlier negation (!client/*.css) that was set in configureMeteorForRspack.
 *
 * @param {string[]} extensions - Array of extensions like ['.css', '.less']
 */
export function applyDelegatedExtensions(extensions, { arch } = {}) {
  if (!extensions || extensions.length === 0) return;

  const initialEntrypoints = getInitialEntrypoints();
  const entrypointContexts = [
    initialEntrypoints.mainClient,
    initialEntrypoints.mainServer,
    ...getClientArchitectureEntries().filter(entry => entry.arch === arch)
      .map(entry => entry.entryFile),
  ]
    .filter(Boolean)
    .map(entrypoint => path.dirname(entrypoint));

  const ignorePatterns = [];
  for (const dir of entrypointContexts) {
    for (const ext of extensions) {
      // ext comes as '.css', glob needs '*.css'
      ignorePatterns.push(`${dir}/*${ext}`);
    }
  }

  if (ignorePatterns.length > 0) {
    // Re-append meteor.modules unignore patterns after the delegation ignores
    // so they take precedence (gitignore semantics: last match wins)
    const meteorAppConfig = getMeteorAppConfig();
    const unignoredFilesAndFolders = buildUnignorePatterns(
      meteorAppConfig?.modules || [],
      { skipLevel: 1 },
    );

    const entrypoints = arch
      ? [meteorAppConfig[isMeteorAppTest() ? 'testModule' : 'mainModule']?.[arch]]
      : Object.values(getMeteorAppEntrypoints());
    setMeteorAppIgnore(
      [...ignorePatterns, ...unignoredFilesAndFolders].join(' '),
      { root: true, entrypoints: entrypoints.filter(value => typeof value === 'string') },
    );

    if (isMeteorAppDebug() || isMeteorAppConfigModernVerbose()) {
      logInfo(`[i] Rspack delegated extensions: ${extensions.join(', ')} (ignored in entry folders)\n    ${process.env.METEOR_IGNORE_ROOT_BY_ENTRYPOINT}`);
    }
  }
}

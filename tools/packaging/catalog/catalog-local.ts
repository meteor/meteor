import type {
  BuildmessageBoundary,
  Catalog,
  FilesBoundary,
  PackageRecord,
  PackageSourceLike,
  VersionRecord,
  WatchBoundary,
  WatchSetLike,
} from "../types";

interface OptimisticBoundary {
  optimisticHashOrNull(filePath: string): string | null;
}

interface GlobModule {
  sync(
    pattern: string,
    options?: { windowsPathsNoEscape?: boolean }
  ): string[];
}

type ProfileFn = <T extends (...args: never[]) => unknown>(
  name: string,
  fn: T
) => T;

const buildmessage =
  require("../../utils/buildmessage.js") as BuildmessageBoundary;
const files = require("../../fs/files") as FilesBoundary & {
  pathSep: string;
  pathResolve(p: string): string;
  getCurrentToolsDir(): string;
};
const watch = require("../../fs/watch") as WatchBoundary;
const PackageSource =
  require("../../isobuild/package-source.js") as new () => PackageSourceLike;
const { sync: glob } = require("glob") as GlobModule;
const { Profile } = require("../../tool-env/profile") as {
  Profile: ProfileFn;
};
const { optimisticHashOrNull } =
  require("../../fs/optimistic") as OptimisticBoundary;

const hasOwn = Object.prototype.hasOwnProperty;

// This variable was duplicated due to an issue on importing it.
// The issue only happens on node 14, and is most surely related to this:
// https://nodejs.org/en/blog/release/v14.0.0/
// !!! When changing this, also change on tools/project-context.js !!!
export const KNOWN_ISOBUILD_FEATURE_PACKAGES: Readonly<
  Record<string, readonly string[]>
> = {
  // This package directly calls Plugin.registerCompiler. Package authors
  // must explicitly depend on this feature package to use the API.
  "isobuild:compiler-plugin": ["1.0.0"],

  // This package directly calls Plugin.registerMinifier. Package authors
  // must explicitly depend on this feature package to use the API.
  "isobuild:minifier-plugin": ["1.0.0"],

  // This package directly calls Plugin.registerLinter. Package authors
  // must explicitly depend on this feature package to use the API.
  "isobuild:linter-plugin": ["1.0.0"],

  // This package is only published in the isopack-2 format, not isopack-1 or
  // older. ie, it contains "source" files for compiler plugins, not just
  // JS/CSS/static assets/head/body.
  "isobuild:isopack-2": ["1.0.0"],

  // This package uses the `prodOnly` metadata flag, which causes it to
  // automatically depend on the `isobuild:prod-only` feature package.
  "isobuild:prod-only": ["1.0.0"],

  // This package depends on a specific version of Cordova. Package authors must
  // explicitly depend on this feature package to indicate that they are not
  // compatible with earlier Cordova versions, which is most likely a result of
  // the Cordova plugins they depend on.
  "isobuild:cordova": ["5.4.0"],

  // This package requires functionality introduced in meteor-tool@1.5.0
  // to enable dynamic module fetching via import(...).
  "isobuild:dynamic-import": ["1.5.0"],

  // This package ensures that processFilesFor{Bundle,Target,Package} are
  // allowed to return a Promise instead of having to await async
  // compilation using fibers and/or futures.
  "isobuild:async-plugins": ["1.6.1"],

  // This package requires functionality introduced in meteor-tools@3.0
  // to enable using top level await
  "isobuild:top-level-await": ["3.0.0"],
};

export interface LocalCatalogInitializeOptions {
  localPackageSearchDirs?: string[] | null;
  explicitlyAddedLocalPackageDirs?: string[] | null;
  buildingIsopackets?: boolean;
  buildingSelfTestCatalog?: boolean;
}

export interface LocalPackageEntry {
  packageSource: PackageSourceLike;
  packageRecord: PackageRecord;
  versionRecord: VersionRecord;
}

/**
 * LocalCatalog represents packages located in the application's
 * package directory, other package directories specified via an
 * environment variable, and core packages in the repo if meteor is
 * being run from a git checkout.
 */
export class LocalCatalog implements Catalog {
  public packages: Record<string, LocalPackageEntry> = {};
  public initialized = false;
  public localPackageSearchDirs: string[] | null = null;
  public explicitlyAddedLocalPackageDirs: string[] = [];
  public effectiveLocalPackageDirs: string[] = [];
  public packageLocationWatchSet: WatchSetLike = new watch.WatchSet();
  private _nextId = 1;

  toString(): string {
    return `LocalCatalog [localPackageSearchDirs=${JSON.stringify(
      this.localPackageSearchDirs
    )}]`;
  }

  /**
   * Initialize the Catalog. This must be called before any other Catalog method.
   */
  async initialize(options: LocalCatalogInitializeOptions = {}): Promise<void> {
    buildmessage.assertInCapture();

    const addPatternsToList = Profile(
      "addPatternsToList",
      (patterns: string[] | null | undefined, list: string[]): void => {
        if (!patterns) {
          return;
        }

        patterns.forEach((pattern) => {
          const normalizedPattern =
            process.platform === "win32"
              ? files.convertToOSPath(pattern)
              : pattern;

          glob(normalizedPattern, {
            // convertToOSPath uses backslashes on Windows. glob treats those
            // as escapes unless this option makes them path separators.
            windowsPathsNoEscape: process.platform === "win32",
          }).forEach((resolvedPath) => list.push(files.pathResolve(resolvedPath)));
        });
      }
    );

    this.localPackageSearchDirs = [];
    addPatternsToList(
      options.localPackageSearchDirs,
      this.localPackageSearchDirs
    );

    this.explicitlyAddedLocalPackageDirs = [];
    addPatternsToList(
      options.explicitlyAddedLocalPackageDirs,
      this.explicitlyAddedLocalPackageDirs
    );

    await this._computeEffectiveLocalPackages();
    await this._loadLocalPackages(
      options.buildingIsopackets,
      options.buildingSelfTestCatalog
    );
    this.initialized = true;
  }

  private _requireInitialized(): void {
    if (!this.initialized) {
      throw new Error("catalog not initialized yet?");
    }
  }

  getAllPackageNames(_options?: Record<string, unknown>): string[] {
    this._requireInitialized();
    return Object.keys(this.packages);
  }

  getAllNonTestPackageNames({
    includeNonCore = true,
  }: { includeNonCore?: boolean } = {}): string[] {
    this._requireInitialized();

    const ret: string[] = [];
    const nonCoreDir =
      files.pathJoin(files.getCurrentToolsDir(), "packages", "non-core") +
      files.pathSep;

    for (const [name, entry] of Object.entries(this.packages)) {
      if (entry.versionRecord.isTest) {
        continue;
      }

      if (!includeNonCore && entry.packageSource.sourceRoot.startsWith(nonCoreDir)) {
        continue;
      }

      ret.push(name);
    }

    return ret;
  }

  getPackage(
    name: string,
    _options: Record<string, unknown> = {}
  ): PackageRecord | null {
    this._requireInitialized();

    if (!hasOwn.call(this.packages, name)) {
      return null;
    }
    return this.packages[name].packageRecord;
  }

  getSortedVersions(name: string): string[] {
    this._requireInitialized();

    if (!hasOwn.call(this.packages, name)) {
      return [];
    }
    return [this.packages[name].versionRecord.version];
  }

  getSortedVersionRecords(name: string): VersionRecord[] {
    this._requireInitialized();

    if (hasOwn.call(KNOWN_ISOBUILD_FEATURE_PACKAGES, name)) {
      return KNOWN_ISOBUILD_FEATURE_PACKAGES[name].map((version) => ({
        version,
        packageName: name,
        dependencies: {},
      }));
    }

    if (!hasOwn.call(this.packages, name)) {
      return [];
    }
    return [this.packages[name].versionRecord];
  }

  getVersion(name: string, version: string): VersionRecord | null {
    this._requireInitialized();

    if (!hasOwn.call(this.packages, name)) {
      return null;
    }
    const versionRecord = this.packages[name].versionRecord;
    if (versionRecord.version !== version) {
      return null;
    }
    return versionRecord;
  }

  getLatestVersion(name: string): VersionRecord | null {
    if (!hasOwn.call(this.packages, name)) {
      return null;
    }
    return this.packages[name].versionRecord;
  }

  getVersionBySourceRoot(sourceRoot: string): VersionRecord | null {
    const packageObj = Object.values(this.packages).find(
      (entry) => entry.packageSource.sourceRoot === sourceRoot
    );
    if (!packageObj) {
      return null;
    }
    return packageObj.versionRecord;
  }

  _computeEffectiveLocalPackages(): Promise<void> {
    buildmessage.assertInCapture();

    this.effectiveLocalPackageDirs = [];

    return buildmessage.enterJob("looking for packages", () => {
      this.explicitlyAddedLocalPackageDirs.forEach((explicitDir) => {
        const packageJsPath = files.pathJoin(explicitDir, "package.js");
        const packageJsHash = optimisticHashOrNull(packageJsPath);

        if (packageJsHash) {
          this.packageLocationWatchSet.addFile(packageJsPath, packageJsHash);
          this.effectiveLocalPackageDirs.push(explicitDir);
        } else {
          // We asked specifically for this directory, but it has no package!
          buildmessage.error("package has no package.js file", {
            file: explicitDir,
          });
        }
      });

      (this.localPackageSearchDirs || []).forEach((searchDir) => {
        const possiblePackageDirs = watch.readAndWatchDirectory(
          this.packageLocationWatchSet,
          {
            absPath: searchDir,
            include: [/\/$/],
          }
        );
        if (possiblePackageDirs === null) {
          return;
        }

        possiblePackageDirs.forEach((subdirEntry) => {
          // readAndWatchDirectory adds a trailing slash to directory names.
          const subdir = subdirEntry.slice(0, subdirEntry.length - 1);
          const absPackageDir = files.pathJoin(searchDir, subdir);

          const packageJsPath = files.pathJoin(absPackageDir, "package.js");
          const packageJsHash = optimisticHashOrNull(packageJsPath);

          if (packageJsHash) {
            this.packageLocationWatchSet.addFile(packageJsPath, packageJsHash);
            this.effectiveLocalPackageDirs.push(absPackageDir);
          }
        });
      });
    });
  }

  async _loadLocalPackages(
    buildingIsopackets?: boolean,
    buildingSelfTestCatalog?: boolean
  ): Promise<void> {
    buildmessage.assertInCapture();

    const initSourceFromDir = async (
      packageDir: string,
      definiteName?: string
    ): Promise<void> => {
      const packageSource = new PackageSource();
      await buildmessage.enterJob(
        {
          title: `reading package from \`${packageDir}\``,
          rootPath: packageDir,
        },
        async () => {
          const initFromPackageDirOptions: {
            buildingIsopackets: boolean;
            buildingSelfTestCatalog: boolean;
            name?: string;
          } = {
            buildingIsopackets: Boolean(buildingIsopackets),
            buildingSelfTestCatalog: Boolean(buildingSelfTestCatalog),
          };
          if (definiteName) {
            initFromPackageDirOptions.name = definiteName;
          }
          await packageSource.initFromPackageDir(
            packageDir,
            initFromPackageDirOptions
          );
          if (buildmessage.jobHasMessages()) {
            return;
          }

          const name = packageSource.name;
          if (hasOwn.call(this.packages, name)) {
            return;
          }

          const dependencies = packageSource.getDependencyMetadata({
            logError: true,
          });

          if (buildmessage.jobHasMessages() || !dependencies) {
            return;
          }

          this.packages[name] = {
            packageSource,
            packageRecord: {
              _id: `PID${this._nextId++}`,
              name,
              maintainers: null,
              lastUpdated: null,
            },
            versionRecord: {
              _id: `VID${this._nextId++}`,
              packageName: name,
              testName: packageSource.testName,
              version: packageSource.version,
              publishedBy: null,
              description: packageSource.metadata.summary,
              git: packageSource.metadata.git,
              dependencies,
              source: null,
              lastUpdated: null,
              published: null,
              isTest: packageSource.isTest,
              debugOnly: packageSource.debugOnly,
              prodOnly: packageSource.prodOnly,
              testOnly: packageSource.testOnly,
              devOnly: packageSource.devOnly,
              deprecated: packageSource.deprecated,
              deprecatedMessage: packageSource.deprecatedMessage,
              containsPlugins: packageSource.containsPlugins(),
            },
          };

          if (!packageSource.isTest && packageSource.testName) {
            await initSourceFromDir(
              packageSource.sourceRoot,
              packageSource.testName
            );
          }
        }
      );
    };

    await buildmessage.enterJob("initializing packages", async () => {
      for (const dir of this.effectiveLocalPackageDirs) {
        await initSourceFromDir(dir);
      }
    });
  }

  getPackageSource(name: string): PackageSourceLike | null {
    if (!hasOwn.call(this.packages, name)) {
      return null;
    }
    return this.packages[name].packageSource;
  }
}

function profileLocalCatalogMethod<
  K extends "initialize" | "_computeEffectiveLocalPackages" | "_loadLocalPackages"
>(method: K): void {
  const original = LocalCatalog.prototype[method];
  LocalCatalog.prototype[method] = Profile(
    `LocalCatalog#${method}`,
    original as (...args: never[]) => unknown
  ) as unknown as LocalCatalog[K];
}

profileLocalCatalogMethod("initialize");
profileLocalCatalogMethod("_computeEffectiveLocalPackages");
profileLocalCatalogMethod("_loadLocalPackages");

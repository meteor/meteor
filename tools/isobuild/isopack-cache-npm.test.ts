const mockBuildInfoFiles: Record<string, unknown> = {};
const mockSavedIsopacks: Array<{ dir: string; options: unknown }> = [];
const mockInitFromPathCalls: Array<{ name: string; dir: string; options: unknown }> = [];
const mockCompileCalls: string[] = [];
const mockIsUpToDate = jest.fn(() => true);

jest.mock("../utils/buildmessage.js", () => ({
  assertInCapture: jest.fn(),
  assertInJob: jest.fn(),
  enterJob: jest.fn(async (_title: unknown, fn: () => unknown) => fn()),
  jobHasMessages: () => false,
  error: jest.fn(),
  _MessageSet: class {
    merge = jest.fn();
  },
}));

jest.mock("../utils/colon-converter.js", () => ({
  convert: (name: string) => name.replace(/:/g, "_"),
}));

jest.mock("../utils/gc.js", () => ({
  requestGarbageCollection: jest.fn(async () => {}),
}));

jest.mock("../tool-env/profile", () => {
  const Profile = (_name: unknown, fn: unknown) => fn;
  (Profile as unknown as { time: (_label: string, fn: () => unknown) => unknown }).time = (
    _label: string,
    fn: () => unknown
  ) => fn();
  return { Profile };
});

jest.mock("../fs/files", () => ({
  mkdir_p: jest.fn(),
  pathJoin: (...parts: string[]) => parts.join("/"),
  rm_recursive_deferred: jest.fn(async () => {}),
  readJSONOrNull: (p: string) =>
    Object.prototype.hasOwnProperty.call(mockBuildInfoFiles, p)
      ? mockBuildInfoFiles[p]
      : null,
}));

jest.mock("../fs/watch", () => ({
  WatchSet: class {
    public merged = 0;
    merge() {
      this.merged++;
    }
    static fromJSON() {
      return new this();
    }
  },
  isUpToDate: (...args: unknown[]) => mockIsUpToDate(...args),
}));

jest.mock("./meteor-npm.js", () => ({
  updateDependencies: jest.fn(async () => true),
}));

jest.mock("./compiler.js", () => ({
  BUILT_BY: "meteor-compiler-test",
  isIsobuildFeaturePackage: (name: string) => name.startsWith("isobuild:"),
  compile: jest.fn(async (packageSource: { name: string }) => {
    mockCompileCalls.push(packageSource.name);
    const mergedWatchSet = { merged: 1 };
    return {
      name: packageSource.name,
      hasCordovaUnibuild: () => false,
      pluginProviderPackageMap: { toJSON: () => ({}) },
      getMergedWatchSet: () => mergedWatchSet,
      setPluginProviderPackageMap: jest.fn(),
      saveToPath: async (dir: string, options: unknown) => {
        mockSavedIsopacks.push({ dir, options });
      },
    };
  }),
  lint: jest.fn(async () => ({ warnings: null, linted: false })),
}));

jest.mock("./isopack.js", () => ({
  Isopack: class {
    public isopackPath: string | null = null;
    public pluginProviderPackageMap = { toJSON: () => ({}) };
    async initFromPath(name: string, dir: string, options: unknown) {
      mockInitFromPathCalls.push({ name, dir, options });
      this.isopackPath = dir;
    }
    async getStrongOrderedUsedAndImpliedPackages() {
      return [];
    }
    setPluginProviderPackageMap() {}
    hasCordovaUnibuild() {
      return false;
    }
    getMergedWatchSet() {
      return { merged: 1 };
    }
  },
}));

import { IsopackCache, prefetchNpmDependencies } from "./isopack-cache";
import { PackageMap } from "../packaging/package-map";
import type { NpmPackageDescriptor, PackageSourceLike } from "../packaging/types";

function makeNpmSource(name: string, sourceRoot: string): PackageSourceLike {
  return {
    name,
    version: "1.0.0",
    sourceRoot,
    testName: null,
    isTest: false,
    debugOnly: false,
    prodOnly: false,
    testOnly: false,
    devOnly: false,
    deprecated: false,
    deprecatedMessage: null,
    metadata: {},
    initFromPackageDir: async () => {},
    getDependencyMetadata: () => ({}),
    containsPlugins: () => false,
    getPackagesToLoadFirst: () => [],
  };
}

describe("IsopackCache kind: npm support", () => {
  beforeEach(() => {
    for (const k of Object.keys(mockBuildInfoFiles)) {
      delete mockBuildInfoFiles[k];
    }
    mockSavedIsopacks.length = 0;
    mockInitFromPathCalls.length = 0;
    mockCompileCalls.length = 0;
    mockIsUpToDate.mockClear();
  });

  test("prefetchNpmDependencies skips kind npm packages", async () => {
    const updateDeps = jest.fn(async () => true);
    const desc: NpmPackageDescriptor = {
      packageName: "acme:pkg",
      npmName: "@acme/pkg",
      version: "1.0.0",
      format: "source",
      sourceRoot: "/app/node_modules/@acme/pkg",
      packageJsPath: "/app/node_modules/@acme/pkg/package.js",
      isopackDirPath: null,
      integrity: "sha-1",
      isWorkspaceSymlink: false,
    };
    const packageMap = new PackageMap(
      { "acme:pkg": "1.0.0" },
      {
        npmCatalog: {
          getPackageDescriptor: () => desc,
          getPackageSource: () => makeNpmSource("acme:pkg", desc.sourceRoot),
        },
      }
    );

    await prefetchNpmDependencies(packageMap, updateDeps);
    expect(updateDeps).not.toHaveBeenCalled();
  });

  test("loads format isopack directly without tropohouse and resolves getSourceRoot", async () => {
    const desc: NpmPackageDescriptor = {
      packageName: "acme:prebuilt",
      npmName: "@acme/prebuilt",
      version: "2.0.0",
      format: "isopack",
      sourceRoot: "/app/node_modules/@acme/prebuilt",
      packageJsPath: null,
      isopackDirPath: "/app/node_modules/@acme/prebuilt/isopack",
      integrity: "sha-iso",
      isWorkspaceSymlink: false,
    };
    const packageMap = new PackageMap(
      { "acme:prebuilt": "2.0.0" },
      {
        npmCatalog: {
          getPackageDescriptor: () => desc,
          getPackageSource: () => null,
        },
      }
    );

    const cache = new IsopackCache({
      packageMap,
      cacheDir: "/app/.meteor/local/isopacks",
      tropohouse: null,
    });

    expect(cache.getSourceRoot("acme:prebuilt", "os")).toBe(
      "/app/node_modules/@acme/prebuilt"
    );

    await cache.buildLocalPackages();
    expect(mockInitFromPathCalls).toEqual([
      {
        name: "acme:prebuilt",
        dir: "/app/node_modules/@acme/prebuilt/isopack",
        options: { pluginCacheDir: undefined },
      },
    ]);
  });

  test("immutable npm source package caches by npmIntegrity without watching, while workspace symlink watches", async () => {
    const immutableDesc: NpmPackageDescriptor = {
      packageName: "acme:lib",
      npmName: "@acme/lib",
      version: "1.0.0",
      format: "source",
      sourceRoot: "/app/node_modules/@acme/lib",
      packageJsPath: "/app/node_modules/@acme/lib/package.js",
      isopackDirPath: null,
      integrity: "integrity-abc",
      isWorkspaceSymlink: false,
    };
    const workspaceDesc: NpmPackageDescriptor = {
      packageName: "acme:linked",
      npmName: "@acme/linked",
      version: "1.0.0",
      format: "source",
      sourceRoot: "/monorepo/packages/linked",
      packageJsPath: "/monorepo/packages/linked/package.js",
      isopackDirPath: null,
      integrity: "integrity-link",
      isWorkspaceSymlink: true,
    };

    const packageMap = new PackageMap(
      { "acme:lib": "1.0.0", "acme:linked": "1.0.0" },
      {
        npmCatalog: {
          getPackageDescriptor: (name) =>
            name === "acme:lib"
              ? immutableDesc
              : name === "acme:linked"
                ? workspaceDesc
                : null,
          getPackageSource: (name) =>
            name === "acme:lib"
              ? makeNpmSource("acme:lib", immutableDesc.sourceRoot)
              : name === "acme:linked"
                ? makeNpmSource("acme:linked", workspaceDesc.sourceRoot)
                : null,
        },
      }
    );

    const cache1 = new IsopackCache({
      packageMap,
      cacheDir: "/app/.meteor/local/isopacks",
      npmCacheDir: "/shared-npm-cache",
    });

    await cache1.buildLocalPackages();
    expect(mockCompileCalls).toEqual(["acme:lib", "acme:linked"]);
    expect(mockSavedIsopacks[0]).toEqual({
      dir: "/shared-npm-cache/acme_lib/integrity-abc",
      options: expect.objectContaining({
        includeIsopackBuildInfo: true,
        npmIntegrity: "integrity-abc",
      }),
    });
    // Only workspace symlink merged into allLoadedLocalPackagesWatchSet
    expect(
      (cache1.allLoadedLocalPackagesWatchSet as unknown as { merged: number })
        .merged
    ).toBe(1);

    // Second build with matching npmIntegrity loads immutable npm package from cache without watch.isUpToDate
    mockCompileCalls.length = 0;
    mockInitFromPathCalls.length = 0;
    mockIsUpToDate.mockClear();
    mockBuildInfoFiles[
      "/shared-npm-cache/acme_lib/integrity-abc/isopack-buildinfo.json"
    ] = {
      includeCordovaUnibuild: false,
      builtBy: "meteor-compiler-test",
      npmIntegrity: "integrity-abc",
      pluginProviderPackageMap: {},
    };
    mockBuildInfoFiles[
      "/app/.meteor/local/isopacks/acme_linked/isopack-buildinfo.json"
    ] = {
      includeCordovaUnibuild: false,
      builtBy: "meteor-compiler-test",
      pluginProviderPackageMap: {},
      pluginDependencies: {},
      unibuildDependencies: {},
    };

    const cache2 = new IsopackCache({
      packageMap,
      cacheDir: "/app/.meteor/local/isopacks",
      npmCacheDir: "/shared-npm-cache",
    });
    await cache2.buildLocalPackages();

    expect(mockCompileCalls).toEqual([]);
    expect(mockInitFromPathCalls.map((c) => c.name)).toEqual([
      "acme:lib",
      "acme:linked",
    ]);
    // isUpToDate called once (only for workspace symlink acme:linked, NOT for acme:lib)
    expect(mockIsUpToDate).toHaveBeenCalledTimes(1);
  });

  test("isolates npm cacheDir from local overrides, wipes _npmCacheDir, and lints workspace symlinks", async () => {
    const mockFiles = jest.requireMock("../fs/files") as {
      rm_recursive_deferred: jest.Mock;
    };
    const mockCompiler = jest.requireMock("./compiler.js") as {
      lint: jest.Mock;
    };
    mockFiles.rm_recursive_deferred.mockClear();

    const workspaceDesc: NpmPackageDescriptor = {
      packageName: "acme:linked",
      npmName: "@acme/linked",
      version: "1.0.0",
      format: "source",
      sourceRoot: "/monorepo/packages/linked",
      packageJsPath: "/monorepo/packages/linked/package.js",
      isopackDirPath: null,
      integrity: "integrity-link",
      isWorkspaceSymlink: true,
    };

    const packageMap = new PackageMap(
      { "acme:linked": "1.0.0" },
      {
        npmCatalog: {
          getPackageDescriptor: () => workspaceDesc,
          getPackageSource: () =>
            makeNpmSource("acme:linked", workspaceDesc.sourceRoot),
        },
      }
    );

    const cache = new IsopackCache({
      packageMap,
      cacheDir: "/app/.meteor/local/isopacks",
      npmCacheDir: "/shared-npm-cache",
      lintPackageWithSourceRoot: workspaceDesc.sourceRoot,
    });

    expect(cache._npmIsopackDir("acme:linked", "hash1")).toBe(
      "/shared-npm-cache/acme_linked/hash1"
    );
    const cacheNoGlobal = new IsopackCache({
      packageMap,
      cacheDir: "/app/.meteor/local/isopacks",
    });
    expect(cacheNoGlobal._npmIsopackDir("acme:linked", "hash1")).toBe(
      "/app/.meteor/local/isopacks/npm/acme_linked"
    );
    expect(
      cacheNoGlobal._checkUpToDate({
        includeCordovaUnibuild: false,
        builtBy: "meteor-compiler-test",
        npmIntegrity: "hash1",
        pluginProviderPackageMap: {},
        pluginDependencies: {},
        unibuildDependencies: {},
      })
    ).toBe(false);

    mockCompiler.lint.mockResolvedValueOnce({
      warnings: { mergeInto: jest.fn(), empty: () => false },
      linted: true,
    });
    await cache.buildLocalPackages();
    const lintMessages = await cache.getLintingMessagesForLocalPackages();
    expect(lintMessages).not.toBeNull();

    await cache.wipeCachedPackages(["acme:linked"]);
    expect(mockFiles.rm_recursive_deferred).toHaveBeenCalledWith(
      "/shared-npm-cache/acme_linked"
    );
    expect(mockFiles.rm_recursive_deferred).toHaveBeenCalledWith(
      "/app/.meteor/local/isopacks/npm/acme_linked"
    );

    mockFiles.rm_recursive_deferred.mockClear();
    await cache.wipeCachedPackages();
    expect(mockFiles.rm_recursive_deferred).toHaveBeenCalledWith(
      "/shared-npm-cache"
    );
  });
});

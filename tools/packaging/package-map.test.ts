jest.mock("../isobuild/compiler.js", () => ({
  isIsobuildFeaturePackage: (name: string) => name.startsWith("isobuild:"),
}));

const mockPrintPackageList = jest.fn();
jest.mock("../utils/utils.js", () => ({
  parsePackageAndVersion: (str: string) => {
    const parts = str.split("@");
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    return { package: parts[0], version: parts[1] };
  },
  printPackageList: (...args: unknown[]) => mockPrintPackageList(...args),
}));

const mockConsoleInfo = jest.fn();
jest.mock("../console/console.js", () => ({
  Console: {
    info: (...args: unknown[]) => mockConsoleInfo(...args),
  },
}));

import { PackageMap, PackageMapDelta } from "./package-map";
import type { NpmPackageDescriptor, PackageSourceLike } from "./types";

function makePackageSource(name: string, sourceRoot: string): PackageSourceLike {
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
  };
}

describe("PackageMap", () => {
  test("classifies local vs versioned packages and strips isobuild feature packages", async () => {
    const localSource = makePackageSource("my:local", "/app/packages/local");
    const localCatalog = {
      getPackageSource: (name: string) =>
        name === "my:local" ? localSource : null,
    };

    const map = new PackageMap(
      {
        "my:local": "1.0.0",
        "meteor": "2.1.0",
        "isobuild:compiler-plugin": "1.0.0",
      },
      { localCatalog }
    );

    expect(map.getInfo("isobuild:compiler-plugin")).toBeNull();
    expect(map.getInfo("my:local")).toEqual({
      kind: "local",
      version: "1.0.0",
      packageSource: localSource,
    });
    expect(map.getInfo("meteor")).toEqual({
      kind: "versioned",
      version: "2.1.0",
      packageSource: null,
    });

    const visited: string[] = [];
    await map.eachPackage((name) => {
      visited.push(name);
    });
    expect(visited.sort()).toEqual(["meteor", "my:local"]);
  });

  test("supports makeSubsetMap, toVersionMap, toJSON, and isSupersetOfJSON", () => {
    const localSource = makePackageSource("localpkg", "/repo/packages/localpkg");
    const map = new PackageMap(
      { localpkg: "1.0.0", corepkg: "3.2.1" },
      {
        localCatalog: {
          getPackageSource: (name: string) =>
            name === "localpkg" ? localSource : null,
        },
      }
    );

    expect(map.toVersionMap()).toEqual({ localpkg: "1.0.0", corepkg: "3.2.1" });
    expect(map.toJSON()).toEqual({
      localpkg: { kind: "local", sourceRoot: "/repo/packages/localpkg" },
      corepkg: { kind: "versioned", version: "3.2.1" },
    });

    expect(
      map.isSupersetOfJSON({
        localpkg: { kind: "local", sourceRoot: "/repo/packages/localpkg" },
      })
    ).toBe(true);
    expect(
      map.isSupersetOfJSON({
        localpkg: { kind: "local", sourceRoot: "/other/path" },
      })
    ).toBe(false);
    expect(
      map.isSupersetOfJSON({
        corepkg: { kind: "versioned", version: "9.9.9" },
      })
    ).toBe(false);
    expect(
      map.isSupersetOfJSON({
        corepkg: { kind: "local", sourceRoot: "/x" },
      })
    ).toBe(false);
    expect(
      map.isSupersetOfJSON({
        missing: { kind: "versioned", version: "1.0.0" },
      })
    ).toBe(false);

    const subset = map.makeSubsetMap(["corepkg"]);
    expect(subset.toVersionMap()).toEqual({ corepkg: "3.2.1" });
    expect(() => map.makeSubsetMap(["nonexistent"])).toThrow(
      "not a subset: nonexistent"
    );
  });

  test("fromReleaseVersion constructs versioned PackageMap including tool", () => {
    const map = PackageMap.fromReleaseVersion({
      tool: "meteor-tool@3.6.3",
      packages: { meteor: "2.1.0", mongo: "2.6.3" },
    });

    expect(map.toVersionMap()).toEqual({
      "meteor-tool": "3.6.3",
      meteor: "2.1.0",
      mongo: "2.6.3",
    });
    expect(map.getInfo("meteor-tool")?.kind).toBe("versioned");

    expect(() =>
      PackageMap.fromReleaseVersion({ tool: "invalid-tool", packages: {} })
    ).toThrow("bad tool in release: invalid-tool");
  });

  test("classifies kind npm with local > npm > versioned precedence and round-trips integrity", () => {
    const localSource = makePackageSource("override:pkg", "/app/packages/override");
    const npmSource = makePackageSource("npm:pkg", "/app/node_modules/@scope/pkg");

    const descriptors: Record<string, NpmPackageDescriptor> = {
      "override:pkg": {
        packageName: "override:pkg",
        npmName: "@scope/override",
        version: "1.0.0",
        format: "source",
        sourceRoot: "/app/node_modules/@scope/override",
        packageJsPath: "/app/node_modules/@scope/override/package.js",
        isopackDirPath: null,
        integrity: "hash-override",
        isWorkspaceSymlink: false,
      },
      "npm:pkg": {
        packageName: "npm:pkg",
        npmName: "@scope/pkg",
        version: "2.3.0",
        format: "source",
        sourceRoot: "/app/node_modules/@scope/pkg",
        packageJsPath: "/app/node_modules/@scope/pkg/package.js",
        isopackDirPath: null,
        integrity: "hash-npm-pkg",
        isWorkspaceSymlink: true,
      },
    };

    const map = new PackageMap(
      {
        "override:pkg": "1.0.0",
        "npm:pkg": "2.3.0",
        "remote:pkg": "0.9.0",
      },
      {
        localCatalog: {
          getPackageSource: (name) =>
            name === "override:pkg" ? localSource : null,
        },
        npmCatalog: {
          getPackageDescriptor: (name) => descriptors[name] || null,
          getPackageSource: (name) => (name === "npm:pkg" ? npmSource : null),
        },
      }
    );

    expect(map.getInfo("override:pkg")?.kind).toBe("local");
    expect(map.getInfo("npm:pkg")).toEqual({
      kind: "npm",
      version: "2.3.0",
      npmName: "@scope/pkg",
      format: "source",
      sourceRoot: "/app/node_modules/@scope/pkg",
      isopackDirPath: null,
      integrity: "hash-npm-pkg",
      isWorkspaceSymlink: true,
      packageSource: npmSource,
    });
    expect(map.getInfo("remote:pkg")?.kind).toBe("versioned");

    const json = map.toJSON();
    expect(json["npm:pkg"]).toEqual({
      kind: "npm",
      npmName: "@scope/pkg",
      version: "2.3.0",
      sourceRoot: "/app/node_modules/@scope/pkg",
      integrity: "hash-npm-pkg",
    });

    expect(map.isSupersetOfJSON({ "npm:pkg": json["npm:pkg"] })).toBe(true);
    expect(
      map.isSupersetOfJSON({
        "npm:pkg": {
          kind: "npm",
          npmName: "@scope/pkg",
          version: "2.3.0",
          sourceRoot: "/app/node_modules/@scope/pkg",
          integrity: "different-hash",
        },
      })
    ).toBe(false);

    const subset = map.makeSubsetMap(["npm:pkg"]);
    expect(subset.getInfo("npm:pkg")?.kind).toBe("npm");

    const fallbackMap = new PackageMap(
      {
        "force-ssl-common": "1.1.2",
        "force-ssl-exact": "1.1.3",
      },
      {
        npmCatalog: {
          getPackageDescriptor: (name) => {
            if (name === "force-ssl-common" || name === "force-ssl-exact") {
              return {
                packageName: name,
                npmName: `@meteorjs/${name}`,
                version: "1.1.3",
                format: "source",
                sourceRoot: `/app/node_modules/@meteorjs/${name}`,
                packageJsPath: `/app/node_modules/@meteorjs/${name}/package.js`,
                isopackDirPath: null,
                integrity: "hash-fsc",
                isWorkspaceSymlink: false,
              };
            }
            return null;
          },
          getPackageSource: () => null,
        },
      }
    );

    expect(fallbackMap.getInfo("force-ssl-common")).toEqual({
      kind: "versioned",
      version: "1.1.2",
      packageSource: null,
    });
    expect(fallbackMap.getInfo("force-ssl-exact")?.kind).toBe("npm");
  });
});

describe("PackageMapDelta", () => {
  beforeEach(() => {
    mockPrintPackageList.mockClear();
    mockConsoleInfo.mockClear();
  });

  test("records added, upgraded, downgraded, removed, breaking, and prerelease flags", async () => {
    const packageMap = new PackageMap({
      added: "1.0.0",
      upgraded: "2.0.0",
      downgraded: "1.1.0",
      unchanged: "1.0.0",
      unanticipated: "1.0.0-beta.1",
      anticipated: "1.0.0-rc.1",
    });

    const delta = new PackageMapDelta({
      packageMap,
      cachedVersions: {
        upgraded: "1.5.0",
        downgraded: "1.2.0",
        unchanged: "1.0.0",
        removed: "0.9.0",
        unanticipated: "0.9.0",
        anticipated: "0.9.0",
      },
      anticipatedPrereleases: {
        anticipated: { "1.0.0-rc.1": true },
      },
      neededToUseUnanticipatedPrereleases: true,
    });

    await delta.init();
    expect(delta.hasChanges()).toBe(true);

    const changes: Record<string, unknown> = {};
    delta.eachChangedPackage((name, info) => {
      changes[name] = info;
    });

    expect(changes).toEqual({
      added: {
        oldVersion: null,
        newVersion: "1.0.0",
        isBackwardsIncompatible: false,
        isUnanticipatedPrerelease: false,
      },
      upgraded: {
        oldVersion: "1.5.0",
        newVersion: "2.0.0",
        isBackwardsIncompatible: true,
        isUnanticipatedPrerelease: false,
      },
      downgraded: {
        oldVersion: "1.2.0",
        newVersion: "1.1.0",
        isBackwardsIncompatible: false,
        isUnanticipatedPrerelease: false,
      },
      removed: {
        oldVersion: "0.9.0",
        newVersion: null,
      },
      unanticipated: {
        oldVersion: "0.9.0",
        newVersion: "1.0.0-beta.1",
        isBackwardsIncompatible: true,
        isUnanticipatedPrerelease: true,
      },
      anticipated: {
        oldVersion: "0.9.0",
        newVersion: "1.0.0-rc.1",
        isBackwardsIncompatible: true,
        isUnanticipatedPrerelease: false,
      },
    });

    delta.displayOnConsole();
    expect(mockPrintPackageList).toHaveBeenCalledTimes(1);
    expect(mockConsoleInfo).toHaveBeenCalledWith(
      expect.stringContaining("not backwards")
    );
    expect(mockConsoleInfo).toHaveBeenCalledWith(
      expect.stringContaining("experimental versions")
    );
  });
});

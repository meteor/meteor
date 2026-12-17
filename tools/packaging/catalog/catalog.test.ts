const mockOfficialRefresh = jest.fn(async () => {});

jest.mock("./catalog-remote.js", () => ({
  DEFAULT_TRACK: "METEOR",
  official: {
    offline: false,
    refresh: (...args: unknown[]) => mockOfficialRefresh(...args),
  },
}));

jest.mock("../../console/console.js", () => ({
  Console: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    url: (value: string) => value,
    isDebugEnabled: () => false,
    printError: jest.fn(),
  },
}));

jest.mock("../../utils/buildmessage.js", () => ({
  assertInJob: jest.fn(),
  capture: jest.fn(async (fn: () => Promise<void> | void) => {
    await fn();
    return {
      hasMessages: () => false,
      hasMessageWithTag: () => false,
    };
  }),
  mergeMessagesIntoCurrentJob: jest.fn(),
  enterJob: jest.fn(async (_title: string, fn: () => unknown) => fn()),
  error: jest.fn(),
}));

import * as catalogModule from "./catalog";
import type { Catalog, PackageRecord, VersionRecord } from "../types";

const {
  LayeredCatalog,
  DEFAULT_TRACK,
  createNullRemoteCatalog,
  isAtmosphereEnabled,
  refreshOrWarn,
  setRefreshFailed,
  setTriedToRefreshRecently,
} = catalogModule;

function makeVersion(packageName: string, version: string): VersionRecord {
  return {
    packageName,
    version,
    dependencies: {},
  };
}

function makePkg(name: string): PackageRecord {
  return {
    _id: `pkg-${name}`,
    name,
    maintainers: null,
    lastUpdated: null,
  };
}

describe("LayeredCatalog and catalog state", () => {
  test("exports DEFAULT_TRACK and updates refresh flags via setters", () => {
    expect(DEFAULT_TRACK).toBe("METEOR");

    setRefreshFailed(true);
    expect(catalogModule.refreshFailed).toBe(true);
    setRefreshFailed(false);
    expect(catalogModule.refreshFailed).toBe(false);

    setTriedToRefreshRecently(true);
    expect(catalogModule.triedToRefreshRecently).toBe(true);
    setTriedToRefreshRecently(false);
    expect(catalogModule.triedToRefreshRecently).toBe(false);
  });

  test("supports legacy 2-arg constructor and preserves sync hits on local layer", async () => {
    const localPkg = makePkg("alpha");
    const localVer = makeVersion("alpha", "1.0.0");
    const local: Catalog = {
      getAllPackageNames: () => ["alpha"],
      getPackage: (name) => (name === "alpha" ? localPkg : null),
      getSortedVersions: (name) => (name === "alpha" ? ["1.0.0"] : []),
      getSortedVersionRecords: (name) => (name === "alpha" ? [localVer] : []),
      getVersion: (name, v) => (name === "alpha" && v === "1.0.0" ? localVer : null),
      getLatestVersion: (name) => (name === "alpha" ? localVer : null),
    };
    const remote: Catalog = {
      getAllPackageNames: async () => ["alpha", "beta"],
      getPackage: async (name) => (name === "beta" ? makePkg("beta") : makePkg("remote-alpha")),
      getSortedVersions: async (name) => (name === "beta" ? ["2.0.0-rc.1", "1.5.0"] : []),
      getSortedVersionRecords: async (name) =>
        name === "beta" ? [makeVersion("beta", "1.5.0")] : [],
      getVersion: async (name, v) =>
        name === "beta" ? makeVersion("beta", v) : null,
      getLatestVersion: async (name) =>
        name === "beta" ? makeVersion("beta", "2.0.0-rc.1") : null,
    };

    const layered = new LayeredCatalog(local, remote);

    // Sync local hit stays synchronous
    expect(layered.getPackage("alpha")).toEqual(localPkg);
    expect(layered.getSortedVersions("alpha")).toEqual(["1.0.0"]);
    expect(layered.getSortedVersionRecords("alpha")).toEqual([localVer]);
    expect(layered.getLatestVersion("alpha")).toEqual(localVer);

    // Miss on local falls through asynchronously to remote
    await expect(layered.getPackage("beta")).resolves.toEqual(makePkg("beta"));
    await expect(layered.getSortedVersions("beta")).resolves.toEqual([
      "2.0.0-rc.1",
      "1.5.0",
    ]);
    await expect(layered.getAllPackageNames()).resolves.toEqual(["alpha", "beta"]);
  });

  test("supports N-layer array precedence and + build-ID guard on final remote layer", async () => {
    const localVer = makeVersion("shared", "1.0.0+local");
    const npmVer = makeVersion("shared", "1.1.0+npm");
    const remoteGetVersion = jest.fn(async (name: string, v: string) =>
      makeVersion(name, v)
    );

    const local: Catalog = {
      getAllPackageNames: () => ["local-only", "shared"],
      getPackage: (name) => (name === "local-only" ? makePkg(name) : null),
      getSortedVersions: (name) => (name === "local-only" ? ["1.0.0"] : []),
      getSortedVersionRecords: () => [],
      getVersion: (name, v) =>
        name === "shared" && v === "1.0.0+local" ? localVer : null,
      getLatestVersion: () => null,
    };
    const middle: Catalog = {
      getAllPackageNames: async () => ["npm-only", "shared"],
      getPackage: async (name) => (name === "npm-only" ? makePkg(name) : null),
      getSortedVersions: async (name) =>
        name === "npm-only" ? ["2.0.0-beta.1", "1.2.0", "1.1.0"] : [],
      getSortedVersionRecords: async (name) =>
        name === "npm-only" ? [makeVersion("npm-only", "1.2.0")] : [],
      getVersion: async (name, v) => {
        if (name === "shared" && v === "1.1.0+npm") return npmVer;
        if (name === "npm-only") return makeVersion(name, v);
        return null;
      },
      getLatestVersion: async (name) =>
        name === "npm-only" ? makeVersion(name, "2.0.0-beta.1") : null,
    };
    const remote: Catalog = {
      getAllPackageNames: async () => ["remote-only", "npm-only"],
      getPackage: async (name) => (name === "remote-only" ? makePkg(name) : null),
      getSortedVersions: async () => ["3.0.0"],
      getSortedVersionRecords: async () => [makeVersion("remote-only", "3.0.0")],
      getVersion: remoteGetVersion,
      getLatestVersion: async () => makeVersion("remote-only", "3.0.0"),
    };

    const layered = new LayeredCatalog([local, middle, remote]);

    expect(layered.localCatalog).toBe(local);
    expect(layered.otherCatalog).toBe(remote);

    await expect(layered.getPackage("npm-only")).resolves.toEqual(
      makePkg("npm-only")
    );
    await expect(layered.getPackage("remote-only")).resolves.toEqual(
      makePkg("remote-only")
    );
    await expect(layered.getAllPackageNames()).resolves.toEqual([
      "local-only",
      "shared",
      "npm-only",
      "remote-only",
    ]);

    // '+' build-IDs resolve in local and non-final middle layers
    await expect(layered.getVersion("shared", "1.0.0+local")).resolves.toEqual(
      localVer
    );
    await expect(layered.getVersion("shared", "1.1.0+npm")).resolves.toEqual(
      npmVer
    );

    // '+' build-IDs never fall through to final remote layer
    await expect(layered.getVersion("remote-only", "3.0.0+build")).resolves.toBeNull();
    expect(remoteGetVersion).not.toHaveBeenCalled();
  });

  test("getLatestMainlineVersion skips prereleases without mutating input array", async () => {
    const versions = ["1.0.0", "1.2.0", "2.0.0-rc.1"];
    const layer: Catalog = {
      getAllPackageNames: () => ["foo"],
      getPackage: () => makePkg("foo"),
      getSortedVersions: () => versions,
      getSortedVersionRecords: () => [],
      getVersion: (name, v) => makeVersion(name, v),
      getLatestVersion: () => null,
    };

    const layered = new LayeredCatalog([layer]);
    const latest = await layered.getLatestMainlineVersion("foo");

    expect(latest).toEqual(makeVersion("foo", "1.2.0"));
    expect(versions).toEqual(["1.0.0", "1.2.0", "2.0.0-rc.1"]);
  });

  test("throws when LayeredCatalog is constructed with empty array", () => {
    expect(() => new LayeredCatalog([])).toThrow(
      "LayeredCatalog requires at least one catalog"
    );
  });

  test("gates Atmosphere refresh and provides createNullRemoteCatalog", async () => {
    const savedEnv = { ...process.env };
    try {
      mockOfficialRefresh.mockClear();
      expect(isAtmosphereEnabled({})).toBe(true);
      expect(isAtmosphereEnabled({ METEOR_DISABLE_ATMOSPHERE: "1" })).toBe(
        false
      );
      expect(
        isAtmosphereEnabled({ METEOR_ATMOSPHERE_MODE: "legacy-opt-in" })
      ).toBe(false);
      expect(
        isAtmosphereEnabled({
          METEOR_ATMOSPHERE_MODE: "legacy-opt-in",
          METEOR_ALLOW_ATMOSPHERE: "1",
        })
      ).toBe(true);

      process.env.METEOR_DISABLE_ATMOSPHERE = "1";
      await expect(refreshOrWarn()).resolves.toBe(true);
      expect(mockOfficialRefresh).not.toHaveBeenCalled();

      const nullCatalog = createNullRemoteCatalog();
      expect(nullCatalog.getAllPackageNames()).toEqual([]);
      expect(nullCatalog.getPackage("meteor")).toBeNull();
      expect(nullCatalog.getSortedVersions("meteor")).toEqual([]);
      expect(nullCatalog.getVersion("meteor", "1.0.0")).toBeNull();
    } finally {
      process.env = savedEnv;
    }
  });

  test("merges non-local versions across layers while keeping local strictly shadowing", async () => {
    const localRecord = makeVersion("local-shadow", "1.0.0");
    const npmRecord = {
      ...makeVersion("force-ssl-common", "1.1.3"),
      description: "npm copy",
    };
    const remote112 = makeVersion("force-ssl-common", "1.1.2");
    const remote113 = {
      ...makeVersion("force-ssl-common", "1.1.3"),
      description: "remote copy",
    };

    const syncLocal: Catalog = {
      getAllPackageNames: () => ["local-shadow"],
      getPackage: (name) => (name === "local-shadow" ? makePkg(name) : null),
      getSortedVersions: (name) => (name === "local-shadow" ? ["1.0.0"] : []),
      getSortedVersionRecords: (name) =>
        name === "local-shadow" ? [localRecord] : [],
      getVersion: () => null,
      getLatestVersion: () => null,
    };
    const syncNpm: Catalog = {
      getAllPackageNames: () => ["force-ssl-common", "local-shadow"],
      getPackage: () => makePkg("force-ssl-common"),
      getSortedVersions: (name) =>
        name === "force-ssl-common" || name === "local-shadow" ? ["1.1.3"] : [],
      getSortedVersionRecords: (name) =>
        name === "force-ssl-common" ? [npmRecord] : [],
      getVersion: (name, version) =>
        name === "force-ssl-common" && version === "1.1.3" ? npmRecord : null,
      getLatestVersion: () => npmRecord,
    };
    const syncRemote: Catalog = {
      getAllPackageNames: () => ["force-ssl-common", "local-shadow"],
      getPackage: () => makePkg("force-ssl-common"),
      getSortedVersions: () => ["1.1.2", "1.1.3"],
      getSortedVersionRecords: () => [remote112, remote113],
      getVersion: (name, version) => {
        if (name !== "force-ssl-common") return null;
        if (version === "1.1.2") return remote112;
        if (version === "1.1.3") return remote113;
        return null;
      },
      getLatestVersion: () => remote113,
    };

    // Sync-only 3-layer catalog stays synchronous and preserves local shadowing.
    const syncLayered = new LayeredCatalog([syncLocal, syncNpm, syncRemote]);
    expect(syncLayered.getSortedVersions("local-shadow")).toEqual(["1.0.0"]);
    expect(syncLayered.getSortedVersionRecords("local-shadow")).toEqual([
      localRecord,
    ]);
    expect(syncLayered.getSortedVersions("force-ssl-common")).toEqual([
      "1.1.2",
      "1.1.3",
    ]);
    expect(syncLayered.getSortedVersionRecords("force-ssl-common")).toEqual([
      remote112,
      npmRecord,
    ]);

    // Async remote layer merges versions while preferring npm on exact 1.1.3 tie.
    const asyncRemote: Catalog = {
      getAllPackageNames: async () => syncRemote.getAllPackageNames(),
      getPackage: async (name) => syncRemote.getPackage(name),
      getSortedVersions: async (name) => syncRemote.getSortedVersions(name),
      getSortedVersionRecords: async (name) =>
        syncRemote.getSortedVersionRecords(name),
      getVersion: async (name, version) => syncRemote.getVersion(name, version),
      getLatestVersion: async (name) => syncRemote.getLatestVersion(name),
    };
    const asyncLayered = new LayeredCatalog([syncLocal, syncNpm, asyncRemote]);

    expect(asyncLayered.getSortedVersions("local-shadow")).toEqual(["1.0.0"]);
    await expect(
      asyncLayered.getSortedVersions("force-ssl-common")
    ).resolves.toEqual(["1.1.2", "1.1.3"]);
    await expect(
      asyncLayered.getSortedVersionRecords("force-ssl-common")
    ).resolves.toEqual([remote112, npmRecord]);
    await expect(
      asyncLayered.getVersion("force-ssl-common", "1.1.2")
    ).resolves.toEqual(remote112);
    await expect(
      asyncLayered.getVersion("force-ssl-common", "1.1.3")
    ).resolves.toEqual(npmRecord);
  });
});

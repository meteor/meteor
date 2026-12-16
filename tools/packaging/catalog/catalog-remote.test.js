const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

jest.mock("../../console/console.js", () => ({
  Console: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock("../../tool-env/profile", () => ({
  Profile: (_name, fn) => fn,
}));

jest.mock("../package-client.js", () => ({
  updateServerPackageData: jest.fn(async () => ({})),
}));

jest.mock("../tropohouse.js", () => ({
  default: {
    wipeAllPackages: jest.fn(async () => {}),
  },
}));

jest.mock("../../meteor-services/config.js", () => ({
  getPackageStorage: jest.fn(),
}));

jest.mock("../../utils/buildmessage.js", () => ({
  enterJob: jest.fn(async (_opts, fn) => fn()),
}));

jest.mock("../../utils/archinfo", () => ({
  mostSpecificMatch: jest.fn((needed, choices) =>
    choices.includes(needed) ? needed : null
  ),
}));

jest.mock("../../utils/utils.js", () => ({
  sleepMs: jest.fn(() => new Promise((resolve) => setTimeout(resolve, 15))),
  generateSubsetsOfIncreasingSize: jest.fn(),
}));

jest.mock("../../fs/files", () => {
  const nodeFs = require("node:fs");
  const nodePath = require("node:path");
  return {
    exists: (p) => nodeFs.existsSync(p),
    mkdir_p: (dir) => {
      nodeFs.mkdirSync(dir, { recursive: true });
      return true;
    },
    convertToOSPath: (p) => p,
    pathDirname: (p) => nodePath.dirname(p),
  };
});

jest.mock("../package-version-parser", () => ({
  parse: (v) => String(v),
  compare: (a, b) => a.localeCompare(b, undefined, { numeric: true }),
}));

const { RemoteCatalog } = require("./catalog-remote.js");

describe("RemoteCatalog backed by node:sqlite", () => {
  const tempDirs = [];
  const catalogs = [];

  function makeDbPath() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meteor-catalog-remote-test-"));
    tempDirs.push(dir);
    return path.join(dir, "packages.data.db");
  }

  afterEach(async () => {
    while (catalogs.length > 0) {
      const cat = catalogs.pop();
      await cat.closePermanently();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("closePermanently is a safe no-op when catalog was never initialized", async () => {
    const catalog = new RemoteCatalog();
    await expect(catalog.closePermanently()).resolves.toBeUndefined();
  });

  test("initializes tables, inserts data with undefined params, and queries accurately", async () => {
    const catalog = new RemoteCatalog();
    catalogs.push(catalog);

    await catalog.initialize({ offline: true, packageStorage: makeDbPath() });

    await catalog.insertData(
      {
        collections: {
          packages: [{ _id: "pkg-1", name: "blaze", maintainers: [] }],
          builds: [],
          versions: [
            {
              _id: "ver-1",
              packageName: "blaze",
              version: "1.1.0",
              // Intentionally leave optional fields absent / undefined-safe
            },
            {
              _id: "ver-2",
              packageName: "blaze",
              version: "1.10.0",
            },
          ],
          releaseTracks: [{ _id: "track-1", name: "METEOR" }],
          releaseVersions: [
            {
              _id: "rel-1",
              track: "METEOR",
              version: "1.1",
              orderKey: "001",
              recommended: true,
              tool: "meteor-tool@1.1.0",
            },
            {
              _id: "rel-2",
              track: "METEOR",
              version: "1.10",
              orderKey: "010",
              recommended: true,
              tool: "meteor-tool@1.10.0",
            },
          ],
        },
        syncToken: { token: "sync-abc", optionalField: undefined },
      },
      true
    );

    const pkg = await catalog.getPackage("blaze");
    expect(pkg).toMatchObject({ _id: "pkg-1", name: "blaze" });

    const ver = await catalog.getVersion("blaze", "1.10.0");
    expect(ver).toMatchObject({ _id: "ver-2", version: "1.10.0" });

    expect(await catalog.getSortedVersions("blaze")).toEqual(["1.1.0", "1.10.0"]);
    expect(await catalog.getReleaseTrack("METEOR")).toMatchObject({ name: "METEOR" });

    // Exact string matching handles SQLite 1.1 vs 1.10 flexible typing.
    const rel110 = await catalog.getReleaseVersion("METEOR", "1.10");
    expect(rel110).toMatchObject({ version: "1.10", tool: "meteor-tool@1.10.0" });

    const recommended = await catalog.getSortedRecommendedReleaseRecords("METEOR");
    expect(recommended.map((r) => r.version)).toEqual(["1.10", "1.1"]);
    expect(await catalog.getNumReleaseVersions("METEOR")).toBe(2);

    await catalog.forceRecommendRelease("METEOR", "1.1");
    expect(await catalog.getReleaseVersion("METEOR", "1.1")).toMatchObject({
      recommended: true,
    });

    expect(await catalog.getSyncToken()).toEqual({ token: "sync-abc" });

    await catalog.setMetadata("custom", { count: 2 });
    expect(await catalog.getMetadata("custom")).toMatchObject({ count: 2 });

    expect(await catalog.shouldShowBanner("METEOR@1.10", new Date("2026-01-01"))).toBe(true);
    await catalog.setBannerShownDate("METEOR@1.10", new Date("2026-06-01"));
    expect(await catalog.shouldShowBanner("METEOR@1.10", new Date("2026-05-01"))).toBe(false);

    // Explicitly verify array element undefined parameter normalization -> NULL.
    await catalog.db.runInTransaction(async (txn) => {
      await txn.execute("UPDATE metadata SET content=? WHERE _id=?", [undefined, "custom"]);
    });
    const rows = await catalog.db._query("SELECT content FROM metadata WHERE _id=?", ["custom"]);
    expect(rows[0].content).toBeNull();

    await catalog.reset();
    expect(await catalog.getAllPackageNames()).toEqual([]);
    expect(await catalog.getAllReleaseTracks()).toEqual([]);
  });

  test("retries transaction on node:sqlite SQLITE_BUSY database lock", async () => {
    const dbPath = makeDbPath();
    const catalog = new RemoteCatalog();
    catalogs.push(catalog);
    await catalog.initialize({ offline: true, packageStorage: dbPath });

    const { DatabaseSync } = require("node:sqlite");
    const blocker = new DatabaseSync(dbPath);
    let released = false;
    let releaseTimer = null;
    try {
      blocker.exec("BEGIN EXCLUSIVE TRANSACTION");
      releaseTimer = setTimeout(() => {
        if (!released) {
          released = true;
          blocker.exec("ROLLBACK");
        }
      }, 20);

      await catalog.db.runInTransaction(async (txn) => {
        await txn.execute("INSERT INTO metadata VALUES (?, ?)", [
          "lock-test",
          JSON.stringify({ _id: "lock-test", ok: true }),
        ]);
      });

      expect(await catalog.getMetadata("lock-test")).toMatchObject({ ok: true });
    } finally {
      if (releaseTimer) {
        clearTimeout(releaseTimer);
      }
      if (!released) {
        released = true;
        try {
          blocker.exec("ROLLBACK");
        } catch {
          // Ignore if no transaction active.
        }
      }
      blocker.close();
    }
  });
});

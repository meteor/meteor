const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { readReleaseToolFromDb } = require("./dev-bundle");

describe("dev-bundle readReleaseToolFromDb", () => {
  const tempDirs = [];

  function makeTempDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meteor-dev-bundle-test-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reads tool version from releaseVersions in WAL-mode sqlite db", () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "packages.data.db");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA journal_mode=WAL");
      db.exec(
        "CREATE TABLE releaseVersions (track TEXT, version TEXT, _id TEXT PRIMARY KEY, content TEXT)"
      );
      db.prepare("INSERT INTO releaseVersions VALUES (?, ?, ?, ?)").run(
        "METEOR",
        "3.4.0",
        "rel-1",
        JSON.stringify({ tool: "meteor-tool@3.4.0", track: "METEOR", version: "3.4.0" })
      );
    } finally {
      db.close();
    }

    expect(readReleaseToolFromDb(dbPath, "METEOR", "3.4.0")).toBe("meteor-tool@3.4.0");
    expect(readReleaseToolFromDb(dbPath, "METEOR", "9.9.9")).toBeNull();
  });

  test("returns null cleanly on invalid JSON or unreadable database", () => {
    const dir = makeTempDir();
    const badJsonDb = path.join(dir, "bad-json.db");
    const db = new DatabaseSync(badJsonDb);
    try {
      db.exec(
        "CREATE TABLE releaseVersions (track TEXT, version TEXT, _id TEXT PRIMARY KEY, content TEXT)"
      );
      db.prepare("INSERT INTO releaseVersions VALUES (?, ?, ?, ?)").run(
        "METEOR",
        "3.4.0",
        "rel-bad",
        "{not-json"
      );
    } finally {
      db.close();
    }

    const errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(readReleaseToolFromDb(badJsonDb, "METEOR", "3.4.0")).toBeNull();
      expect(readReleaseToolFromDb(path.join(dir, "missing.db"), "METEOR", "3.4.0")).toBeNull();
      expect(errSpy).toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });

  test("distinguishes numeric-equivalent versions like 1.1 and 1.10 under STRING affinity", () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "affinity.db");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(
        "CREATE TABLE releaseVersions (track STRING, version STRING, _id TEXT PRIMARY KEY, content TEXT)"
      );
      const insert = db.prepare("INSERT INTO releaseVersions VALUES (?, ?, ?, ?)");
      insert.run(
        "METEOR",
        "1.1",
        "rel-11",
        JSON.stringify({ tool: "meteor-tool@1.1", track: "METEOR", version: "1.1" })
      );
      insert.run(
        "METEOR",
        "1.10",
        "rel-110",
        JSON.stringify({ tool: "meteor-tool@1.10", track: "METEOR", version: "1.10" })
      );
    } finally {
      db.close();
    }

    expect(readReleaseToolFromDb(dbPath, "METEOR", "1.10")).toBe("meteor-tool@1.10");
    expect(readReleaseToolFromDb(dbPath, "METEOR", "1.1")).toBe("meteor-tool@1.1");
  });
});

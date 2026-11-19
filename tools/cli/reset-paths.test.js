// Runs the meteor reset location checks with Windows paths on any OS. Z: is a
// drive mapped to \\server\share. On Windows the native realpath of a path on
// Z: is the UNC path of the share, and Meteor's standard paths cannot
// represent it.

const mockDirs = [
  "app",
  "app\\.meteor\\local",
  "app\\.meteor\\local\\db",
  "app\\node_modules\\.cache\\meteor",
  "app\\_build",
  "app\\..build",
];

jest.mock("path", () => jest.requireActual("path").win32);

jest.mock("fs", () => {
  const toUnc = (p) => p.replace(/^z:\\/i, "\\\\server\\share\\");
  const enoent = (p) =>
    Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
  // Z:\app and \\server\share\app are the same directory, so they share an inode.
  const statSync = (p, { throwIfNoEntry = true } = {}) => {
    const i = mockDirs.findIndex((dir) => `\\\\server\\share\\${dir}` === toUnc(p));
    if (i !== -1) return { dev: 1n, ino: BigInt(i + 1) };
    if (throwIfNoEntry) throw enoent(p);
    return undefined;
  };
  return {
    statSync,
    realpathSync: {
      native: (p) => {
        statSync(p);
        return toUnc(p);
      },
    },
  };
});

// The path helpers convert as they do on Windows. Converting a UNC path to a
// standard path prefixes it with the system drive, so code that passes a
// realpath result through convertToStandardPath and then stats it gets ENOENT
// here, as it does on Windows.
jest.mock("../fs/files", () => {
  const { win32 } = jest.requireActual("path");
  const { toDosPath, toPosixPath } =
    jest.requireActual("../static-assets/server/mini-files");
  const fs = require("fs");
  const convertToOSPath = (p) => toDosPath(p);
  const stat = (p) => fs.statSync(convertToOSPath(p));
  return {
    convertToOSPath,
    convertToStandardPath: (p) => toPosixPath(p),
    pathJoin: (...parts) =>
      toPosixPath(win32.join(...parts.map((p) => toDosPath(p, true))), true),
    pathResolve: (...parts) =>
      toPosixPath(win32.resolve(...parts.map((p) => toDosPath(p)))),
    stat,
    statOrNull: (p) => {
      try {
        return stat(p);
      } catch {
        return null;
      }
    },
  };
});

const {
  resolveAppDir,
  findLocalDirOutsideApp,
  keepResetPathsInsideApp,
} = require("./reset-paths.js");

describe("meteor reset on a mapped Windows drive", () => {
  const originalSystemDrive = process.env.SystemDrive;

  beforeAll(() => {
    process.env.SystemDrive = "C:";
  });

  afterAll(() => {
    if (originalSystemDrive === undefined) {
      delete process.env.SystemDrive;
    } else {
      process.env.SystemDrive = originalSystemDrive;
    }
  });

  it("resolves the app dir to the UNC path", () => {
    expect(resolveAppDir("/z/app")).toBe("\\\\server\\share\\app");
  });

  it("finds the local dir inside the app", () => {
    const realAppDir = resolveAppDir("/z/app");
    expect(findLocalDirOutsideApp("/z/app", realAppDir, [".meteor/local"]))
      .toBeNull();
  });

  it("keeps the paths that exist in the app and skips the local dir", () => {
    const realAppDir = resolveAppDir("/z/app");
    expect(keepResetPathsInsideApp(realAppDir, ["/z/app/.meteor/local"], [
      "/z/app/node_modules/.cache/meteor",
      "/z/app/_build",
      "/z/app/..build",
      "/z/app/build-assets",
      "/z/app/.meteor/local/db",
    ])).toEqual([
      "/z/app/node_modules/.cache/meteor",
      "/z/app/_build",
      "/z/app/..build",
    ]);
  });
});

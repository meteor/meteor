const writtenJson = [];
const mockBuilderComplete = jest.fn(async () => {});
const mockBuilderAbort = jest.fn(async () => {});

jest.mock("./builder.js", () => ({
  __esModule: true,
  default: class MockBuilder {
    async init() {}
    reserve() {}
    async write() {}
    async writeJson(relPath, data) {
      writtenJson.push({ relPath, data });
    }
    async complete() {
      return mockBuilderComplete();
    }
    async abort() {
      return mockBuilderAbort();
    }
  },
}));

jest.mock("./compiler.js", () => ({ BUILT_BY: "isobuild-test" }));
jest.mock("./linker.js", () => ({}));
jest.mock("./bundler.js", () => ({}));
jest.mock("./build-plugin.js", () => ({}));
jest.mock("./unibuild.js", () => ({ Unibuild: class {} }));
jest.mock("../tool-env/meteor-config", () => ({ getMeteorConfig: () => ({}) }));
jest.mock("../tool-env/profile", () => ({ Profile: (_name, fn) => fn }));
jest.mock("../tool-env/isopackets.js", () => ({
  ISOPACKETS: {},
  makeIsopacketBuildContext: jest.fn(),
}));
jest.mock("../tool-env/rspack", () => ({ __esModule: true, default: {} }));
jest.mock("../runners/run-log", () => ({ runLogInstance: {} }));
jest.mock("../console/console.js", () => ({
  Console: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));
jest.mock("../utils/archinfo", () => ({}));
jest.mock("../utils/buildmessage.js", () => ({
  assertInCapture: jest.fn(),
  error: jest.fn(),
  enterJob: jest.fn(async (_opts, fn) => fn()),
}));
jest.mock("../fs/fsFixPath", () => ({}));
jest.mock("../utils/colon-converter.js", () => ({
  convert: (value) => value,
}));
jest.mock("../utils/utils.js", () => ({}));
jest.mock("../utils/gc.js", () => ({
  requestGarbageCollection: jest.fn(),
}));
jest.mock("../fs/files", () => ({
  getCurrentNodeBinDir: () => "/node/bin",
  getDevBundle: () => "/dev_bundle",
  pathJoin: (...parts) => parts.join("/"),
}));
jest.mock("../fs/watch", () => ({
  WatchSet: class {
    toJSON() {
      return {};
    }
  },
}));

const { Isopack } = require("./isopack.js");

function makeMinimalIsopack() {
  const pkg = new Isopack();
  pkg.name = "test:pkg";
  pkg.version = "1.0.0";
  pkg.metadata = { summary: "test package" };
  pkg.isTest = false;
  pkg.unibuilds = [];
  pkg.plugins = {};
  pkg.toolsOnDisk = [];
  pkg.includeTool = false;
  pkg.pluginWatchSet = { toJSON: () => ({}) };
  pkg.pluginProviderPackageMap = { toJSON: () => ({}) };
  pkg.hasCordovaUnibuild = () => false;
  pkg.canWriteLegacyBuilds = () => false;
  return pkg;
}

describe("Isopack#saveToPath", () => {
  beforeEach(() => {
    writtenJson.length = 0;
    mockBuilderComplete.mockClear();
    mockBuilderAbort.mockClear();
  });

  test("writes isopack-buildinfo.json without npmIntegrity when omitted", async () => {
    const pkg = makeMinimalIsopack();

    await pkg.saveToPath("/tmp/fake-isopack-out", {
      includeIsopackBuildInfo: true,
    });

    const buildInfoEntry = writtenJson.find(
      (entry) => entry.relPath === "isopack-buildinfo.json",
    );
    expect(buildInfoEntry).toBeDefined();
    expect(buildInfoEntry.data).not.toHaveProperty("npmIntegrity");
    expect(mockBuilderComplete).toHaveBeenCalledTimes(1);
    expect(mockBuilderAbort).not.toHaveBeenCalled();
  });

  test("includes npmIntegrity in isopack-buildinfo.json when provided", async () => {
    const pkg = makeMinimalIsopack();

    await pkg.saveToPath("/tmp/fake-isopack-out", {
      includeIsopackBuildInfo: true,
      npmIntegrity: "sha512-abc",
    });

    const buildInfoEntry = writtenJson.find(
      (entry) => entry.relPath === "isopack-buildinfo.json",
    );
    expect(buildInfoEntry).toBeDefined();
    expect(buildInfoEntry.data.npmIntegrity).toBe("sha512-abc");
    expect(mockBuilderComplete).toHaveBeenCalledTimes(1);
  });
});

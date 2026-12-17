const nodeModulesDirectoryCalls = [];
const rebuildIfNonPortableMock = jest.fn(async () => {});

jest.mock("./isopack.js", () => ({
  Isopack: class MockIsopack {
    initFromOptions(options) {
      this.name = options.name;
      this.version = options.version;
      this.npmDiscards = options.npmDiscards;
      this.plugins = options.plugins || {};
      this.pluginWatchSet = options.pluginWatchSet;
      this.unibuilds = [];
      this.sourceProcessors = {
        compiler: {},
        linter: {},
      };
    }

    displayName() {
      return this.name || "the app";
    }

    async ensurePluginsInitialized() {}

    addUnibuild(unibuild) {
      this.unibuilds.push(unibuild);
    }
  },
}));

jest.mock("./meteor-npm.js", () => ({
  updateDependencies: jest.fn(async () => true),
}));

jest.mock("./bundler.js", () => ({
  NodeModulesDirectory: class MockNodeModulesDirectory {
    constructor(options) {
      nodeModulesDirectoryCalls.push(options);
      this.sourcePath = options.sourcePath;
      this.packageManaged = Boolean(options.packageManaged);
      this.local = Boolean(options.local);
    }

    isPortable() {
      return true;
    }

    async rebuildIfNonPortable() {
      return rebuildIfNonPortableMock();
    }
  },
  buildJsImage: jest.fn(),
}));

jest.mock("./build-plugin.js", () => ({
  SourceProcessorSet: class MockSourceProcessorSet {
    merge() {}

    classifyFilename() {
      return { type: "unmatched" };
    }

    isEmpty() {
      return true;
    }
  },
}));

jest.mock("./linter-plugin.js", () => ({}));
jest.mock("./compiler-deprecated-compile-step.js", () => ({}));

jest.mock("../fs/watch", () => ({
  readAndWatchFile: jest.fn(),
}));

jest.mock("../fs/files", () => ({
  exists: jest.fn(() => true),
  pathJoin: (...parts) => parts.join("/"),
  pathResolve: (...parts) => parts.join("/"),
  pathBasename: (p) => p.split("/").pop(),
  withCache: async (fn) => fn(),
}));

jest.mock("../fs/optimistic", () => ({
  optimisticReadFile: jest.fn(() => null),
  optimisticHashOrNull: jest.fn(() => null),
}));

jest.mock("../utils/archinfo", () => ({
  host: () => "os.linux.x86_64",
  matches: () => true,
}));

jest.mock("../utils/buildmessage.js", () => ({
  assertInCapture: jest.fn(),
  assertInJob: jest.fn(),
  jobHasMessages: () => false,
  enterJob: jest.fn(async (_opts, fn) => fn()),
  capture: jest.fn(async (fn) => fn()),
  error: jest.fn(),
  exception: jest.fn(),
  markBoundary: (fn) => fn,
}));

jest.mock("../utils/colon-converter.js", () => ({
  convert: (value) => value,
}));

jest.mock("../console/console.js", () => ({
  Console: {
    yield: jest.fn(async () => {}),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock("../tool-env/profile", () => ({
  Profile: (_name, fn) => fn,
}));

const compiler = require("./compiler.js");

function makePackageSource(overrides = {}) {
  const packageSource = {
    name: "test:pkg",
    metadata: { summary: "test package" },
    version: "1.0.0",
    isTest: false,
    pluginWatchSet: { clone: () => ({ merge: jest.fn(), addFile: jest.fn() }) },
    pluginInfo: {},
    cordovaDependencies: {},
    npmDiscards: null,
    includeTool: false,
    debugOnly: false,
    prodOnly: false,
    testOnly: false,
    devOnly: false,
    typesEntry: null,
    typesDir: null,
    typesModules: null,
    usePackageNodeModules: false,
    packageNodeModulesPath: null,
    npmCacheDirectory: null,
    npmDevCacheDirectory: null,
    npmDependencies: {},
    architectures: [],
    ...overrides,
  };

  packageSource.architectures = [
    {
      arch: "os",
      kind: "main",
      uses: [],
      implies: [],
      watchSet: { clone: () => ({ addFile: jest.fn() }) },
      localNodeModulesDirs: {},
      declaredExports: [],
      pkg: packageSource,
      getFiles: () => ({ sources: [], assets: [] }),
    },
  ];

  return packageSource;
}

describe("compiler.compile packageManaged propagation", () => {
  const originalForcePortable = process.env.METEOR_FORCE_PORTABLE;

  beforeEach(() => {
    nodeModulesDirectoryCalls.length = 0;
    rebuildIfNonPortableMock.mockClear();
    delete process.env.METEOR_FORCE_PORTABLE;
  });

  afterAll(() => {
    if (originalForcePortable === undefined) {
      delete process.env.METEOR_FORCE_PORTABLE;
    } else {
      process.env.METEOR_FORCE_PORTABLE = originalForcePortable;
    }
  });

  test("sets packageManaged: false and rebuilds Meteor-managed .npm dependencies", async () => {
    const packageSource = makePackageSource({
      usePackageNodeModules: false,
      npmCacheDirectory: "/tmp/pkg/.npm/package",
      npmDependencies: { lodash: "4.17.21" },
    });

    await compiler.compile(packageSource, {
      isopackCache: { getIsopack: jest.fn() },
    });

    expect(nodeModulesDirectoryCalls).toHaveLength(1);
    expect(nodeModulesDirectoryCalls[0]).toMatchObject({
      sourcePath: "/tmp/pkg/.npm/package/node_modules",
      local: false,
      packageManaged: false,
    });
    expect(rebuildIfNonPortableMock).toHaveBeenCalledTimes(1);
  });

  test("sets packageManaged: true and skips rebuilding package-managed node_modules", async () => {
    const packageSource = makePackageSource({
      usePackageNodeModules: true,
      packageNodeModulesPath: "/tmp/npm-pkg/node_modules",
    });

    await compiler.compile(packageSource, {
      isopackCache: { getIsopack: jest.fn() },
    });

    expect(nodeModulesDirectoryCalls).toHaveLength(1);
    expect(nodeModulesDirectoryCalls[0]).toMatchObject({
      sourcePath: "/tmp/npm-pkg/node_modules",
      local: false,
      packageManaged: true,
    });
    expect(rebuildIfNonPortableMock).not.toHaveBeenCalled();
  });
});

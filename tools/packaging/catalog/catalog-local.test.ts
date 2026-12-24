const mockErrors: Array<{ message: string; options?: unknown }> = [];
const mockJobOrder: string[] = [];
const mockUnsettledTopLevelJobs = new Set<string>();
let mockJobHasMessages = false;

jest.mock("../../utils/buildmessage.js", () => ({
  assertInCapture: jest.fn(),
  enterJob: jest.fn(async (opts: unknown, fn: () => unknown) => {
    const title =
      typeof opts === "string"
        ? opts
        : (opts as { title?: string } | null)?.title || "unnamed";
    mockJobOrder.push(`enter:${title}`);
    const isTopLevelSibling =
      title === "looking for packages" || title === "initializing packages";
    if (isTopLevelSibling) {
      if (mockUnsettledTopLevelJobs.size > 0) {
        throw new Error(
          `Progress transition from done => !done (overlap with ${Array.from(mockUnsettledTopLevelJobs).join(", ")})`
        );
      }
      mockUnsettledTopLevelJobs.add(title);
    }
    try {
      await Promise.resolve();
      return await fn();
    } finally {
      await Promise.resolve();
      if (isTopLevelSibling) {
        mockUnsettledTopLevelJobs.delete(title);
      }
      mockJobOrder.push(`exit:${title}`);
    }
  }),
  jobHasMessages: () => mockJobHasMessages,
  error: jest.fn((message: string, options?: unknown) => {
    mockErrors.push({ message, options });
  }),
}));

const mockExistingPackageJs = new Set<string>();
const mockSearchDirs: Record<string, string[] | null> = {};
const mockPackageDefs: Record<
  string,
  {
    name: string;
    version: string;
    testName?: string | null;
    isTest?: boolean;
  }
> = {};

jest.mock("../../fs/files", () => ({
  pathJoin: (...parts: string[]) => parts.join("/"),
  pathResolve: (p: string) => p,
  pathSep: "/",
  convertToOSPath: (p: string) => p,
  getCurrentToolsDir: () => "/tools",
}));

jest.mock("../../fs/watch", () => ({
  WatchSet: class {
    public files: Array<{ path: string; hash: string }> = [];
    addFile(filePath: string, hash: string) {
      this.files.push({ path: filePath, hash });
    }
  },
  readAndWatchDirectory: jest.fn((_ws: unknown, { absPath }: { absPath: string }) => {
    return Object.prototype.hasOwnProperty.call(mockSearchDirs, absPath)
      ? mockSearchDirs[absPath]
      : null;
  }),
}));

jest.mock("../../fs/optimistic", () => ({
  optimisticHashOrNull: (filePath: string) =>
    mockExistingPackageJs.has(filePath) ? `hash-${filePath}` : null,
}));

jest.mock("glob", () => ({
  sync: (pattern: string) => [pattern],
}));

jest.mock("../../tool-env/profile", () => ({
  Profile: (_name: string, fn: unknown) => fn,
}));

jest.mock("../../isobuild/package-source.js", () => {
  return class MockPackageSource {
    public name = "";
    public version = "";
    public sourceRoot = "";
    public testName: string | null = null;
    public isTest = false;
    public debugOnly = false;
    public prodOnly = false;
    public testOnly = false;
    public devOnly = false;
    public deprecated = false;
    public deprecatedMessage: string | null = null;
    public metadata: { summary?: string | null; git?: string | null } = {};

    async initFromPackageDir(
      dir: string,
      options?: { name?: string }
    ): Promise<void> {
      const def = mockPackageDefs[dir];
      this.sourceRoot = dir;
      this.name = options?.name || def.name;
      this.version = def.version;
      this.isTest = Boolean(options?.name && options.name === def.testName);
      this.testName = this.isTest ? null : def.testName || null;
      this.metadata = { summary: `summary for ${this.name}`, git: null };
    }

    getDependencyMetadata() {
      return { meteor: { constraint: "2.0.0", references: [] } };
    }

    containsPlugins() {
      return false;
    }
  };
});

import {
  KNOWN_ISOBUILD_FEATURE_PACKAGES,
  LocalCatalog,
} from "./catalog-local";

describe("LocalCatalog", () => {
  beforeEach(() => {
    mockErrors.length = 0;
    mockJobOrder.length = 0;
    mockUnsettledTopLevelJobs.clear();
    mockJobHasMessages = false;
    mockExistingPackageJs.clear();
    for (const key of Object.keys(mockSearchDirs)) delete mockSearchDirs[key];
    for (const key of Object.keys(mockPackageDefs)) delete mockPackageDefs[key];
  });

  test("throws when queried before initialization", () => {
    const catalog = new LocalCatalog();
    expect(() => catalog.getAllPackageNames()).toThrow(
      "catalog not initialized yet?"
    );
  });

  test("loads explicit and search-dir packages with first-seen precedence and test packages", async () => {
    mockExistingPackageJs.add("/explicit/pkg-a/package.js");
    mockExistingPackageJs.add("/search1/pkg-b/package.js");
    mockExistingPackageJs.add("/search2/pkg-a-dup/package.js");
    mockExistingPackageJs.add("/search2/pkg-c/package.js");

    mockSearchDirs["/search1"] = ["pkg-b/"];
    mockSearchDirs["/search2"] = ["pkg-a-dup/", "pkg-c/"];

    mockPackageDefs["/explicit/pkg-a"] = {
      name: "pkg-a",
      version: "1.0.0",
      testName: "local-test:pkg-a",
    };
    mockPackageDefs["/search1/pkg-b"] = { name: "pkg-b", version: "2.0.0" };
    mockPackageDefs["/search2/pkg-a-dup"] = {
      name: "pkg-a",
      version: "9.9.9",
    };
    mockPackageDefs["/search2/pkg-c"] = { name: "pkg-c", version: "3.0.0" };

    const catalog = new LocalCatalog();
    await catalog.initialize({
      explicitlyAddedLocalPackageDirs: ["/explicit/pkg-a"],
      localPackageSearchDirs: ["/search1", "/search2"],
    });

    expect(catalog.getAllPackageNames().sort()).toEqual([
      "local-test:pkg-a",
      "pkg-a",
      "pkg-b",
      "pkg-c",
    ]);
    expect(catalog.getAllNonTestPackageNames().sort()).toEqual([
      "pkg-a",
      "pkg-b",
      "pkg-c",
    ]);

    // Explicit dir took precedence over search2 duplicate
    expect(catalog.getVersion("pkg-a", "1.0.0")?.version).toBe("1.0.0");
    expect(catalog.getVersion("pkg-a", "9.9.9")).toBeNull();
    expect(catalog.getPackage("pkg-a")?.name).toBe("pkg-a");
    expect(catalog.getSortedVersions("pkg-b")).toEqual(["2.0.0"]);
    expect(catalog.getLatestVersion("pkg-c")?.version).toBe("3.0.0");
    expect(catalog.getPackageSource("pkg-a")?.sourceRoot).toBe("/explicit/pkg-a");
    expect(catalog.getVersionBySourceRoot("/search1/pkg-b")?.packageName).toBe(
      "pkg-b"
    );

    // Isobuild feature packages come from KNOWN_ISOBUILD_FEATURE_PACKAGES
    const featureRecords = catalog.getSortedVersionRecords(
      "isobuild:compiler-plugin"
    );
    expect(featureRecords).toEqual([
      {
        version: KNOWN_ISOBUILD_FEATURE_PACKAGES["isobuild:compiler-plugin"][0],
        packageName: "isobuild:compiler-plugin",
        dependencies: {},
      },
    ]);
  });

  test("records buildmessage error when explicit package dir lacks package.js", async () => {
    const catalog = new LocalCatalog();
    await catalog.initialize({
      explicitlyAddedLocalPackageDirs: ["/missing/pkg"],
      localPackageSearchDirs: [],
    });

    expect(mockErrors).toEqual([
      {
        message: "package has no package.js file",
        options: { file: "/missing/pkg" },
      },
    ]);
  });

  test("awaits looking-for-packages job completion before starting initializing-packages", async () => {
    mockExistingPackageJs.add("/search1/pkg-a/package.js");
    mockSearchDirs["/search1"] = ["pkg-a/"];
    mockPackageDefs["/search1/pkg-a"] = { name: "pkg-a", version: "1.0.0" };

    const catalog = new LocalCatalog();
    await catalog.initialize({
      explicitlyAddedLocalPackageDirs: [],
      localPackageSearchDirs: ["/search1"],
    });

    const exitLooking = mockJobOrder.indexOf("exit:looking for packages");
    const enterInitializing = mockJobOrder.indexOf("enter:initializing packages");
    expect(exitLooking).toBeGreaterThan(-1);
    expect(enterInitializing).toBeGreaterThan(exitLooking);
  });
});

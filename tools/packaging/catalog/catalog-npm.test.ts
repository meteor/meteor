const mockBuildMessages: Array<{ message: string; options?: unknown }> = [];
let mockJobHasMessages = false;

jest.mock("./catalog-remote.js", () => ({
  DEFAULT_TRACK: "METEOR",
  official: {},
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
  assertInCapture: jest.fn(),
  enterJob: jest.fn(async (_opts: unknown, fn: () => unknown) => fn()),
  jobHasMessages: () => mockJobHasMessages,
  error: jest.fn((message: string, options?: unknown) => {
    mockBuildMessages.push({ message, options });
  }),
}));

jest.mock("../../isobuild/package-source.js", () => {
  const fs = require("fs");
  const path = require("path");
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
    public initOptions: Record<string, unknown> = {};

    async initFromPackageDir(
      dir: string,
      options: Record<string, unknown> = {}
    ): Promise<void> {
      this.initOptions = options;
      this.sourceRoot = dir;
      const pkgJson = JSON.parse(
        fs.readFileSync(path.join(dir, "package.json"), "utf8")
      );
      this.name = String(options.name || pkgJson.meteor?.packageName || pkgJson.name);
      this.version = String(pkgJson.version || "0.0.0");
      this.isTest = this.name.startsWith("local-test:");
      this.testName = null;
      this.metadata = { summary: `mock summary for ${this.name}`, git: null };
    }

    getDependencyMetadata() {
      return {
        meteor: { constraint: "2.0.0", references: [{ arch: "os" }] },
      };
    }

    containsPlugins() {
      return false;
    }
  };
});

import * as fs from "fs";
import * as path from "path";
import { LayeredCatalog } from "./catalog";
import {
  NpmCatalog,
  detectWorkspaceSymlink,
  parseNpmMeteorManifest,
} from "./catalog-npm";
import {
  createTempWorkspace,
  installHoistedFixture,
  installPnpmStyleFixture,
  installWorkspaceSymlinkFixture,
  writeNpmMeteorPackage,
} from "../testing/npm-package-fixtures";
import type { Catalog, PackageRecord, VersionRecord } from "../types";

describe("parseNpmMeteorManifest and detectWorkspaceSymlink", () => {
  test("skips plain npm packages without a meteor block", () => {
    const ws = createTempWorkspace();
    try {
      const pkgDir = path.join(ws.rootDir, "plain");
      writeNpmMeteorPackage(pkgDir, { name: "lodash", version: "4.17.21" });
      const raw = fs.readFileSync(path.join(pkgDir, "package.json"), "utf8");
      expect(parseNpmMeteorManifest(JSON.parse(raw), pkgDir)).toEqual({
        ok: false,
        skip: true,
      });
    } finally {
      ws.cleanup();
    }
  });

  test("validates source and isopack manifests and rejects path traversal", () => {
    const ws = createTempWorkspace();
    try {
      const srcDir = path.join(ws.rootDir, "src-pkg");
      writeNpmMeteorPackage(srcDir, {
        name: "@scope/src-pkg",
        version: "1.2.3",
        meteor: { packageName: "scope:src-pkg", format: "source" },
        packageJsContent: "Package.describe({ version: '1.2.3' });",
      });
      const srcParsed = parseNpmMeteorManifest(
        JSON.parse(fs.readFileSync(path.join(srcDir, "package.json"), "utf8")),
        srcDir
      );
      expect(srcParsed.ok).toBe(true);
      if (srcParsed.ok) {
        expect(srcParsed.descriptor.packageName).toBe("scope:src-pkg");
        expect(srcParsed.descriptor.format).toBe("source");
        expect(srcParsed.descriptor.integrity).toMatch(/^[a-f0-9]{64}$/);
      }

      const escapePkg = parseNpmMeteorManifest(
        {
          name: "@scope/bad",
          version: "1.0.0",
          meteor: {
            packageName: "scope:bad",
            format: "source",
            packageJs: "../outside/package.js",
          },
        },
        srcDir
      );
      expect(escapePkg).toEqual({
        ok: false,
        skip: false,
        error: expect.stringContaining("escapes the package root"),
      });

      const escapeIsopack = parseNpmMeteorManifest(
        {
          name: "@scope/bad-iso",
          version: "1.0.0",
          meteor: {
            packageName: "scope:bad-iso",
            format: "isopack",
            isopackDir: "../outside/isopack",
          },
        },
        srcDir
      );
      expect(escapeIsopack).toEqual({
        ok: false,
        skip: false,
        error: expect.stringContaining("escapes the package root"),
      });

      const badName = parseNpmMeteorManifest(
        {
          name: "@scope/bad-name",
          version: "1.0.0",
          meteor: { packageName: "INVALID_UPPER" },
        },
        srcDir
      );
      expect(badName).toEqual({
        ok: false,
        skip: false,
        error: expect.stringContaining('invalid "meteor.packageName"'),
      });
    } finally {
      ws.cleanup();
    }
  });

  test("distinguishes pnpm store symlinks from workspace symlinks", () => {
    const ws = createTempWorkspace();
    try {
      const appDir = path.join(ws.rootDir, "app");
      const fixtureDir = path.join(ws.rootDir, "pkg-src");
      writeNpmMeteorPackage(fixtureDir, {
        name: "@acme/alpha",
        version: "1.0.0",
        meteor: { packageName: "acme:alpha" },
        packageJsContent: "",
      });

      const pnpmLink = installPnpmStyleFixture(
        appDir,
        "@acme/alpha",
        "1.0.0",
        fixtureDir
      );
      const pnpmReal = fs.realpathSync(pnpmLink);
      expect(detectWorkspaceSymlink(pnpmLink, pnpmReal)).toBe(false);

      const workspaceLink = installWorkspaceSymlinkFixture(
        appDir,
        "@acme/beta",
        fixtureDir
      );
      const workspaceReal = fs.realpathSync(workspaceLink);
      expect(detectWorkspaceSymlink(workspaceLink, workspaceReal)).toBe(true);
    } finally {
      ws.cleanup();
    }
  });
});

describe("NpmCatalog", () => {
  beforeEach(() => {
    mockBuildMessages.length = 0;
    mockJobHasMessages = false;
  });

  test("discovers hoisted, pnpm, and workspace-symlinked Meteor packages and transitive deps", async () => {
    const ws = createTempWorkspace();
    try {
      const appDir = path.join(ws.rootDir, "app");
      const pkgA = path.join(ws.rootDir, "fixtures/a");
      const pkgB = path.join(ws.rootDir, "fixtures/b");
      const pkgPlain = path.join(ws.rootDir, "fixtures/plain");
      const pkgTransitive = path.join(ws.rootDir, "fixtures/transitive");
      const pkgWorkspace = path.join(ws.rootDir, "workspace-c");

      writeNpmMeteorPackage(pkgA, {
        name: "@acme/pkg-a",
        version: "1.0.0",
        dependencies: { "@acme/transitive": "1.0.0", "plain-lib": "1.0.0" },
        meteor: { packageName: "acme:pkg-a" },
        packageJsContent: "",
      });
      writeNpmMeteorPackage(pkgTransitive, {
        name: "@acme/transitive",
        version: "1.2.0",
        meteor: { packageName: "acme:transitive" },
        packageJsContent: "",
      });
      writeNpmMeteorPackage(pkgB, {
        name: "@acme/pkg-b",
        version: "2.0.0",
        meteor: { packageName: "acme:pkg-b" },
        packageJsContent: "",
      });
      writeNpmMeteorPackage(pkgPlain, {
        name: "plain-lib",
        version: "1.0.0",
      });
      writeNpmMeteorPackage(pkgWorkspace, {
        name: "@acme/workspace-c",
        version: "0.5.0",
        meteor: { packageName: "acme:workspace-c" },
        packageJsContent: "",
      });

      writeNpmMeteorPackage(appDir, {
        name: "my-app",
        version: "1.0.0",
        dependencies: {
          "@acme/pkg-a": "1.0.0",
          "@acme/pkg-b": "2.0.0",
          "@acme/workspace-c": "workspace:*",
          "plain-lib": "1.0.0",
        },
      });

      installHoistedFixture(appDir, "@acme/pkg-a", pkgA);
      installHoistedFixture(appDir, "@acme/transitive", pkgTransitive);
      installHoistedFixture(appDir, "plain-lib", pkgPlain);
      installPnpmStyleFixture(appDir, "@acme/pkg-b", "2.0.0", pkgB);
      installWorkspaceSymlinkFixture(appDir, "@acme/workspace-c", pkgWorkspace);

      const catalog = new NpmCatalog();
      await catalog.initialize({ projectDir: appDir });

      expect(catalog.getConflicts()).toEqual([]);
      expect(catalog.getErrors()).toEqual([]);
      expect(catalog.getAllPackageNames().sort()).toEqual([
        "acme:pkg-a",
        "acme:pkg-b",
        "acme:transitive",
        "acme:workspace-c",
      ]);

      expect(catalog.getPackageDescriptor("acme:pkg-a")?.isWorkspaceSymlink).toBe(
        false
      );
      expect(catalog.getPackageDescriptor("acme:pkg-b")?.isWorkspaceSymlink).toBe(
        false
      );
      expect(
        catalog.getPackageDescriptor("acme:workspace-c")?.isWorkspaceSymlink
      ).toBe(true);
      expect(catalog.getVersion("acme:transitive", "1.2.0")?.version).toBe(
        "1.2.0"
      );

      const pkgASource = catalog.getPackageSource("acme:pkg-a") as unknown as {
        initOptions: Record<string, unknown>;
      };
      expect(pkgASource.initOptions.usePackageNodeModules).toBe(true);
    } finally {
      ws.cleanup();
    }
  });

  test("fails closed on duplicate meteor.packageName across different npm packages or versions", async () => {
    const ws = createTempWorkspace();
    try {
      const appDir = path.join(ws.rootDir, "app");
      const pkgOne = path.join(ws.rootDir, "fixtures/one");
      const pkgTwo = path.join(ws.rootDir, "fixtures/two");
      const pkgV1 = path.join(ws.rootDir, "fixtures/v1");
      const pkgV2 = path.join(ws.rootDir, "fixtures/v2");

      writeNpmMeteorPackage(pkgOne, {
        name: "@org/first",
        version: "1.0.0",
        meteor: { packageName: "shared:name" },
        packageJsContent: "",
      });
      writeNpmMeteorPackage(pkgTwo, {
        name: "@org/second",
        version: "1.0.0",
        meteor: { packageName: "shared:name" },
        packageJsContent: "",
      });

      writeNpmMeteorPackage(pkgV1, {
        name: "@org/versioned",
        version: "1.0.0",
        dependencies: { "@org/nested-helper": "1.0.0" },
        meteor: { packageName: "org:versioned" },
        packageJsContent: "",
      });
      writeNpmMeteorPackage(pkgV2, {
        name: "@org/versioned",
        version: "2.0.0",
        meteor: { packageName: "org:versioned" },
        packageJsContent: "",
      });

      const helperDir = path.join(ws.rootDir, "fixtures/helper");
      writeNpmMeteorPackage(helperDir, {
        name: "@org/nested-helper",
        version: "1.0.0",
        dependencies: { "@org/versioned": "2.0.0" },
        meteor: { packageName: "org:helper" },
        packageJsContent: "",
      });

      writeNpmMeteorPackage(appDir, {
        name: "conflict-app",
        version: "1.0.0",
        dependencies: {
          "@org/first": "1.0.0",
          "@org/second": "1.0.0",
          "@org/versioned": "1.0.0",
        },
      });

      installHoistedFixture(appDir, "@org/first", pkgOne);
      installHoistedFixture(appDir, "@org/second", pkgTwo);
      const installedV1 = installHoistedFixture(appDir, "@org/versioned", pkgV1);
      installHoistedFixture(appDir, "@org/nested-helper", helperDir);
      installHoistedFixture(
        path.join(appDir, "node_modules", "@org", "nested-helper"),
        "@org/versioned",
        pkgV2
      );
      expect(fs.existsSync(installedV1)).toBe(true);

      const catalog = new NpmCatalog();
      await catalog.initialize({ projectDir: appDir });

      const conflicts = catalog.getConflicts();
      expect(conflicts.map((c) => c.kind).sort()).toEqual([
        "duplicate-npm-package",
        "duplicate-version",
      ]);
      expect(mockBuildMessages.length).toBeGreaterThanOrEqual(2);
    } finally {
      ws.cleanup();
    }
  });

  test("loads prebuilt format isopack metadata and works inside 3-layer LayeredCatalog", async () => {
    const ws = createTempWorkspace();
    try {
      const appDir = path.join(ws.rootDir, "app");
      const isoPkgDir = path.join(ws.rootDir, "fixtures/prebuilt");

      writeNpmMeteorPackage(isoPkgDir, {
        name: "@acme/prebuilt",
        version: "2.1.0",
        meteor: { packageName: "acme:prebuilt", format: "isopack" },
        isopackJson: {
          "isopack-2": {
            name: "acme:prebuilt",
            version: "2.1.0",
            summary: "Prebuilt isopack package",
            plugins: [],
            builds: [{ arch: "os", path: "os.json" }],
          },
        },
        unibuilds: {
          "os.json": {
            uses: [{ package: "meteor", constraint: "2.0.0" }],
          },
        },
      });

      writeNpmMeteorPackage(appDir, {
        name: "iso-app",
        version: "1.0.0",
        dependencies: { "@acme/prebuilt": "2.1.0" },
      });
      installHoistedFixture(appDir, "@acme/prebuilt", isoPkgDir);

      const npmCatalog = new NpmCatalog();
      await npmCatalog.initialize({ projectDir: appDir });

      const prebuiltVer = npmCatalog.getVersion("acme:prebuilt", "2.1.0");
      expect(prebuiltVer?.description).toBe("Prebuilt isopack package");
      expect(prebuiltVer?.dependencies.meteor).toEqual({
        constraint: "2.0.0",
        references: [{ arch: "os" }],
      });

      const localOverride: Catalog = {
        getAllPackageNames: () => ["local:pkg"],
        getPackage: (name): PackageRecord | null =>
          name === "local:pkg"
            ? { _id: "L1", name, maintainers: null, lastUpdated: null }
            : null,
        getSortedVersions: (name) => (name === "local:pkg" ? ["9.0.0"] : []),
        getSortedVersionRecords: () => [],
        getVersion: (): VersionRecord | null => null,
        getLatestVersion: () => null,
      };
      const remoteFallback: Catalog = {
        getAllPackageNames: async () => ["acme:prebuilt", "remote:only"],
        getPackage: async (name) =>
          name === "remote:only"
            ? { _id: "R1", name, maintainers: null, lastUpdated: null }
            : { _id: "R2", name, maintainers: null, lastUpdated: null },
        getSortedVersions: async () => ["0.1.0"],
        getSortedVersionRecords: async () => [],
        getVersion: async () => null,
        getLatestVersion: async () => null,
      };

      const layered = new LayeredCatalog([
        localOverride,
        npmCatalog,
        remoteFallback,
      ]);

      expect(await layered.getSortedVersions("acme:prebuilt")).toEqual([
        "2.1.0",
      ]);
      await expect(layered.getPackage("remote:only")).resolves.toMatchObject({
        name: "remote:only",
      });
    } finally {
      ws.cleanup();
    }
  });
});

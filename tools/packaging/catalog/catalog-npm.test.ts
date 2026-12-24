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
    private hasTests = false;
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
      this.hasTests = Boolean(pkgJson.meteor?.hasTests);
      this.testName =
        !this.isTest && this.hasTests ? `local-test:${this.name}` : null;
      this.metadata = { summary: `mock summary for ${this.name}`, git: null };
    }

    getDependencyMetadata() {
      if (this.isTest && this.hasTests) {
        return {
          [this.name.replace(/^local-test:/, "")]: {
            constraint: null,
            references: [{ arch: "os" }],
          },
          meteor: { constraint: "2.0.0", references: [{ arch: "os" }] },
        };
      }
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
  isValidNpmPackageName,
  parseNpmMeteorManifest,
  toOsPath,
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
        expect(srcParsed.descriptor.integrity).toMatch(/^[a-f0-9]{128}$/);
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
        "0.1.0",
        "2.1.0",
      ]);
      expect(await layered.getSortedVersions("local:pkg")).toEqual(["9.0.0"]);
      await expect(layered.getPackage("remote:only")).resolves.toMatchObject({
        name: "remote:only",
      });
    } finally {
      ws.cleanup();
    }
  });

  test("rejects traversal package names, symlink escapes, malformed isopack JSON, and updates integrity & version", async () => {
    expect(isValidNpmPackageName("@acme/widget")).toBe(true);
    expect(isValidNpmPackageName("../escape")).toBe(false);
    expect(isValidNpmPackageName("@acme/../escape")).toBe(false);
    expect(toOsPath("/C/app/pkg", "win32")).toBe("C:\\app\\pkg");

    const ws = createTempWorkspace();
    try {
      const appDir = path.join(ws.rootDir, "app");
      const outsideSecret = path.join(ws.rootDir, "secret.json");
      fs.writeFileSync(outsideSecret, JSON.stringify({ secret: true }));

      writeNpmMeteorPackage(appDir, {
        name: "hardening-app",
        version: "1.0.0",
        dependencies: {
          "../secret": "1.0.0",
          "@acme/src": "2.3.4",
          "@acme/iso-escape": "1.0.0",
          "@acme/bad-json": "1.0.0",
          "@acme/multi-arch": "1.2.0",
        },
      });

      // Traversal dependency dir outside node_modules should never be traversed
      const srcDir = path.join(ws.rootDir, "pkg-src");
      writeNpmMeteorPackage(srcDir, {
        name: "@acme/src",
        version: "2.3.4",
        meteor: { packageName: "acme:src", format: "source" },
        packageJsContent: "Package.describe({ summary: 'no explicit version' });\n",
      });
      fs.writeFileSync(path.join(srcDir, "main.js"), "export const v = 1;\n");
      const hashBefore = parseNpmMeteorManifest(
        JSON.parse(fs.readFileSync(path.join(srcDir, "package.json"), "utf8")),
        srcDir
      );
      fs.writeFileSync(path.join(srcDir, "main.js"), "export const v = 2;\n");
      const hashAfter = parseNpmMeteorManifest(
        JSON.parse(fs.readFileSync(path.join(srcDir, "package.json"), "utf8")),
        srcDir
      );
      expect(hashBefore.ok && hashAfter.ok).toBe(true);
      if (hashBefore.ok && hashAfter.ok) {
        expect(hashAfter.descriptor.integrity).not.toBe(
          hashBefore.descriptor.integrity
        );
      }

      // Escaping symlink inside prebuilt isopack build path
      const isoEscapeDir = path.join(ws.rootDir, "pkg-iso-escape");
      writeNpmMeteorPackage(isoEscapeDir, {
        name: "@acme/iso-escape",
        version: "1.0.0",
        meteor: {
          packageName: "acme:iso-escape",
          format: "isopack",
          isopackDir: "./iso",
        },
      });
      fs.mkdirSync(path.join(isoEscapeDir, "iso"), { recursive: true });
      fs.symlinkSync(outsideSecret, path.join(isoEscapeDir, "iso", "escape.json"));
      fs.writeFileSync(
        path.join(isoEscapeDir, "iso", "isopack.json"),
        JSON.stringify({
          "isopack-2": {
            name: "acme:iso-escape",
            version: "1.0.0",
            builds: [{ arch: "os", path: "escape.json" }],
          },
        })
      );

      // Malformed isopack.json
      const badJsonDir = path.join(ws.rootDir, "pkg-bad-json");
      writeNpmMeteorPackage(badJsonDir, {
        name: "@acme/bad-json",
        version: "1.0.0",
        meteor: {
          packageName: "acme:bad-json",
          format: "isopack",
          isopackDir: "./iso",
        },
      });
      fs.mkdirSync(path.join(badJsonDir, "iso"), { recursive: true });
      fs.writeFileSync(path.join(badJsonDir, "iso", "isopack.json"), "{invalid");

      // Multi-arch constraint merging (os unconstrained + web.browser constrained + implies)
      const multiArchDir = path.join(ws.rootDir, "pkg-multi-arch");
      writeNpmMeteorPackage(multiArchDir, {
        name: "@acme/multi-arch",
        version: "1.2.0",
        meteor: {
          packageName: "acme:multi-arch",
          format: "isopack",
          isopackDir: "./iso",
        },
      });
      fs.mkdirSync(path.join(multiArchDir, "iso"), { recursive: true });
      fs.writeFileSync(
        path.join(multiArchDir, "iso", "isopack.json"),
        JSON.stringify({
          "isopack-2": {
            name: "acme:multi-arch",
            version: "1.2.0",
            builds: [
              { arch: "os", path: "os.json" },
              { arch: "web.browser", path: "web.json" },
            ],
          },
        })
      );
      fs.writeFileSync(
        path.join(multiArchDir, "iso", "os.json"),
        JSON.stringify({ uses: [{ package: "ecmascript", constraint: null }] })
      );
      fs.writeFileSync(
        path.join(multiArchDir, "iso", "web.json"),
        JSON.stringify({
          uses: [{ package: "ecmascript", constraint: "0.16.0" }],
          implies: [{ package: "check", constraint: "1.3.0" }],
        })
      );

      installHoistedFixture(appDir, "@acme/src", srcDir);
      installHoistedFixture(appDir, "@acme/iso-escape", isoEscapeDir);
      installHoistedFixture(appDir, "@acme/bad-json", badJsonDir);
      installHoistedFixture(appDir, "@acme/multi-arch", multiArchDir);

      const npmCatalog = new NpmCatalog();
      await npmCatalog.initialize({ projectDir: appDir });

      expect(npmCatalog.getPackageSource("acme:src")?.version).toBe("2.3.4");
      expect(npmCatalog.getPackage("acme:iso-escape")).toBeNull();
      expect(npmCatalog.getPackage("acme:bad-json")).toBeNull();
      expect(
        npmCatalog.getErrors().some((msg) => msg.includes("outside the package root"))
      ).toBe(true);
      expect(
        npmCatalog.getErrors().some((msg) => msg.includes("Failed to parse"))
      ).toBe(true);

      const multiVer = npmCatalog.getVersion("acme:multi-arch", "1.2.0");
      expect(multiVer?.dependencies.ecmascript.constraint).toBe("0.16.0");
      expect(multiVer?.dependencies.check).toEqual({
        constraint: "1.3.0",
        references: [{ arch: "web.browser", implied: true }],
      });
    } finally {
      ws.cleanup();
    }
  });

  test("enforces app-level meteor.packageMap trust mapping and allows unmapped packages", async () => {
    const ws = createTempWorkspace();
    try {
      const trustedDir = path.join(ws.rootDir, "pkg-trusted");
      const untrustedDir = path.join(ws.rootDir, "pkg-untrusted");
      const unmappedDir = path.join(ws.rootDir, "pkg-unmapped");

      writeNpmMeteorPackage(trustedDir, {
        name: "@trusted/widget",
        version: "1.0.0",
        meteor: { packageName: "acme:widget", format: "source" },
        packageJsContent:
          "Package.describe({ name: 'acme:widget', version: '1.0.0' });\n",
      });
      writeNpmMeteorPackage(untrustedDir, {
        name: "@evil/widget",
        version: "1.0.0",
        meteor: { packageName: "acme:widget", format: "source" },
        packageJsContent:
          "Package.describe({ name: 'acme:widget', version: '1.0.0' });\n",
      });
      writeNpmMeteorPackage(unmappedDir, {
        name: "@acme/extra",
        version: "1.0.0",
        meteor: { packageName: "acme:extra", format: "source" },
        packageJsContent:
          "Package.describe({ name: 'acme:extra', version: '1.0.0' });\n",
      });

      const appAllowedDir = path.join(ws.rootDir, "app-allowed");
      writeNpmMeteorPackage(appAllowedDir, {
        name: "app-allowed",
        version: "1.0.0",
        dependencies: {
          "@trusted/widget": "1.0.0",
          "@acme/extra": "1.0.0",
        },
        extraFiles: {},
      });
      const allowedPkgJsonPath = path.join(appAllowedDir, "package.json");
      const allowedPkgJson = JSON.parse(
        fs.readFileSync(allowedPkgJsonPath, "utf8")
      ) as Record<string, unknown>;
      allowedPkgJson.meteor = {
        packageMap: {
          "acme:widget": "@trusted/widget",
        },
      };
      fs.writeFileSync(allowedPkgJsonPath, JSON.stringify(allowedPkgJson, null, 2));
      installHoistedFixture(appAllowedDir, "@trusted/widget", trustedDir);
      installHoistedFixture(appAllowedDir, "@acme/extra", unmappedDir);

      const allowedCatalog = new NpmCatalog();
      await allowedCatalog.initialize({ projectDir: appAllowedDir });
      expect(allowedCatalog.getErrors()).toEqual([]);
      expect(allowedCatalog.getPackageDescriptor("acme:widget")?.npmName).toBe(
        "@trusted/widget"
      );
      expect(allowedCatalog.getPackageDescriptor("acme:extra")?.npmName).toBe(
        "@acme/extra"
      );

      const appSpoofedDir = path.join(ws.rootDir, "app-spoofed");
      writeNpmMeteorPackage(appSpoofedDir, {
        name: "app-spoofed",
        version: "1.0.0",
        dependencies: {
          "@evil/widget": "1.0.0",
        },
      });
      const spoofedPkgJsonPath = path.join(appSpoofedDir, "package.json");
      const spoofedPkgJson = JSON.parse(
        fs.readFileSync(spoofedPkgJsonPath, "utf8")
      ) as Record<string, unknown>;
      spoofedPkgJson.meteor = {
        packageMap: {
          "acme:widget": "@trusted/widget",
          "INVALID_METEOR": "@trusted/widget",
          "acme:bad-target": "../escape",
        },
      };
      fs.writeFileSync(spoofedPkgJsonPath, JSON.stringify(spoofedPkgJson, null, 2));
      installHoistedFixture(appSpoofedDir, "@evil/widget", untrustedDir);

      const spoofedCatalog = new NpmCatalog();
      await spoofedCatalog.initialize({ projectDir: appSpoofedDir });
      expect(spoofedCatalog.getPackage("acme:widget")).toBeNull();
      expect(spoofedCatalog.getConflicts()).toEqual([
        expect.objectContaining({
          packageName: "acme:widget",
          kind: "trust-mismatch",
          existing: expect.objectContaining({ npmName: "@trusted/widget" }),
          conflicting: expect.objectContaining({ npmName: "@evil/widget" }),
        }),
      ]);
      expect(
        spoofedCatalog.getErrors().some((msg) => msg.includes("Untrusted npm package"))
      ).toBe(true);
      expect(
        spoofedCatalog.getErrors().some((msg) => msg.includes("Invalid Meteor package name"))
      ).toBe(true);
      expect(
        spoofedCatalog.getErrors().some((msg) => msg.includes("Invalid npm package target"))
      ).toBe(true);
    } finally {
      ws.cleanup();
    }
  });

  test("validates canonical format isopack name, version, schemaVersion, and plugin paths", () => {
    const ws = createTempWorkspace();
    try {
      const outsidePlugin = path.join(ws.rootDir, "outside-plugin.json");
      fs.writeFileSync(outsidePlugin, JSON.stringify({}));

      const wrongNameDir = path.join(ws.rootDir, "wrong-name");
      writeNpmMeteorPackage(wrongNameDir, {
        name: "@acme/iso-check",
        version: "1.0.0",
        meteor: { packageName: "acme:iso-check", format: "isopack" },
        isopackJson: {
          "isopack-2": {
            name: "acme:different",
            version: "1.0.0",
            builds: [],
          },
        },
      });
      const wrongNameResult = parseNpmMeteorManifest(
        JSON.parse(fs.readFileSync(path.join(wrongNameDir, "package.json"), "utf8")),
        wrongNameDir
      );
      expect(wrongNameResult).toEqual({
        ok: false,
        skip: false,
        error: expect.stringContaining("does not match meteor.packageName"),
      });

      const wrongVersionDir = path.join(ws.rootDir, "wrong-version");
      writeNpmMeteorPackage(wrongVersionDir, {
        name: "@acme/iso-ver",
        version: "1.0.0",
        meteor: { packageName: "acme:iso-ver", format: "isopack" },
        isopackJson: {
          "isopack-2": {
            name: "acme:iso-ver",
            version: "2.0.0",
            builds: [],
          },
        },
      });
      const wrongVersionResult = parseNpmMeteorManifest(
        JSON.parse(
          fs.readFileSync(path.join(wrongVersionDir, "package.json"), "utf8")
        ),
        wrongVersionDir
      );
      expect(wrongVersionResult).toEqual({
        ok: false,
        skip: false,
        error: expect.stringContaining("does not match package.json version"),
      });

      const badSchemaResult = parseNpmMeteorManifest(
        {
          name: "@acme/iso-schema",
          version: "1.0.0",
          meteor: {
            packageName: "acme:iso-schema",
            format: "isopack",
            schemaVersion: 2,
          },
        },
        wrongNameDir
      );
      expect(badSchemaResult).toEqual({
        ok: false,
        skip: false,
        error: expect.stringContaining('unsupported "meteor.schemaVersion": 2'),
      });

      const escapingPluginDir = path.join(ws.rootDir, "escaping-plugin");
      writeNpmMeteorPackage(escapingPluginDir, {
        name: "@acme/iso-plugin",
        version: "1.0.0",
        meteor: { packageName: "acme:iso-plugin", format: "isopack" },
        isopackJson: {
          "isopack-2": {
            name: "acme:iso-plugin",
            version: "1.0.0",
            plugins: [{ name: "my-plugin", arch: "os", path: "../outside-plugin.json" }],
            builds: [],
          },
        },
      });
      const escapingPluginResult = parseNpmMeteorManifest(
        JSON.parse(
          fs.readFileSync(path.join(escapingPluginDir, "package.json"), "utf8")
        ),
        escapingPluginDir
      );
      expect(escapingPluginResult).toEqual({
        ok: false,
        skip: false,
        error: expect.stringContaining("escapes the package root"),
      });
    } finally {
      ws.cleanup();
    }
  });

  test("pins local-test:<pkg> self-dependency to exact tested NpmCatalog version", async () => {
    const ws = createTempWorkspace();
    try {
      const appDir = path.join(ws.rootDir, "app");
      const srcDir = path.join(ws.rootDir, "src-testable");
      writeNpmMeteorPackage(srcDir, {
        name: "@acme/testable",
        version: "1.9.1",
        meteor: { packageName: "acme:testable", format: "source", hasTests: true },
        packageJsContent: "Package.describe({ version: '1.9.1' });",
      });
      installHoistedFixture(appDir, "@acme/testable", srcDir);
      fs.writeFileSync(
        path.join(appDir, "package.json"),
        JSON.stringify({
          name: "test-app",
          dependencies: { "@acme/testable": "^1.9.1" },
        })
      );

      const catalog = new NpmCatalog();
      await catalog.initialize({ projectDir: appDir });

      const testRecord = catalog.getVersion("local-test:acme:testable", "1.9.1");
      expect(testRecord).not.toBeNull();
      expect(testRecord?.dependencies["acme:testable"].constraint).toBe("=1.9.1");
      expect(testRecord?.dependencies.meteor.constraint).toBe("2.0.0");
    } finally {
      ws.cleanup();
    }
  });
});

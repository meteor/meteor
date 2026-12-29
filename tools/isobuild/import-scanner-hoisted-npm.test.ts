import path from "path";

const posix = path.posix;

jest.mock("../fs/files", () => ({
  mkdir_p: jest.fn(),
  pathJoin: (...parts: string[]) => posix.join(...parts),
  pathRelative: (from: string, to: string) => posix.relative(from, to),
  pathResolve: (...parts: string[]) => posix.resolve(...parts),
  pathNormalize: (p: string) => posix.normalize(p),
  pathExtname: (p: string) => posix.extname(p),
  pathDirname: (p: string) => posix.dirname(p),
  pathIsAbsolute: (p: string) => posix.isAbsolute(p),
  convertToOSPath: (p: string) => p,
  convertToPosixPath: (p: string) => p.replace(/\\/g, "/"),
  containsPath: (path1: string, path2: string) => {
    const relPath = posix.relative(path1, path2);
    return !(relPath.startsWith("..") || relPath.startsWith("/"));
  },
  realpathOrNull: (p: string) => p,
  writeFileAtomically: jest.fn(),
  readFile: jest.fn(() => ""),
}));

jest.mock("../fs/watch", () => ({
  sha1: (data: string | Buffer) => `sha1-${String(data).length}`,
}));

jest.mock("../utils/archinfo", () => ({
  matches: (arch: string, pattern: string) => arch.startsWith(pattern),
  isLegacyArch: () => false,
}));

jest.mock("./js-analyze.js", () => ({
  findImportedModuleIdentifiers: jest.fn(() => ({})),
}));

jest.mock("./css-modules", () => ({
  cssToCommonJS: jest.fn((css: string) => css),
}));

jest.mock("../utils/buildmessage.js", () => ({
  error: jest.fn(),
}));

jest.mock("../tool-env/profile", () => {
  const Profile = (_name: unknown, fn: unknown) => fn;
  return {
    __esModule: true,
    Profile,
  };
});

jest.mock("../tool-env/rspack", () => ({
  __esModule: true,
  default: {
    isRspackOutputFile: () => false,
  },
}));

jest.mock("source-map", () => ({
  SourceNode: class {},
  SourceMapConsumer: class {},
}));

jest.mock("../fs/optimistic", () => ({
  optimisticReadFile: jest.fn(() => null),
  optimisticStatOrNull: jest.fn(() => null),
  optimisticLStatOrNull: jest.fn(() => null),
  optimisticHashOrNull: jest.fn(() => null),
  optimisticLookupPackageJsonArray: jest.fn(() => []),
}));

jest.mock("optimism", () => ({
  wrap: (fn: unknown) => fn,
}));

jest.mock("@meteorjs/reify/lib/compiler", () => ({
  compile: jest.fn(() => ({ code: "" })),
}));

jest.mock("@meteorjs/reify/lib/parsers/acorn", () => ({
  parse: jest.fn(),
}));

jest.mock("@meteorjs/reify/lib/parsers/babel", () => ({
  parse: jest.fn(),
}));

jest.mock("./resolver", () => ({
  __esModule: true,
  default: class MockResolver {
    static getOrCreate = jest.fn(() => new MockResolver());
    static isTopLevel = jest.fn(() => true);
    static isNative = jest.fn(() => false);
    static getNativeStubId = jest.fn((id: string) => id);
    resolve = jest.fn(() => "missing");
    statOrNull = jest.fn(() => null);
  },
}));

jest.mock("lru-cache", () =>
  jest.fn().mockImplementation(() => new Map()),
);

import ImportScanner from "./import-scanner";

function makeScanner({
  name,
  sourceRoot,
  nodeModulesPaths,
}: {
  name: string;
  sourceRoot: string;
  nodeModulesPaths: string[];
}) {
  return new ImportScanner({
    name,
    bundleArch: "os.osx.arm64",
    extensions: [".js", ".json"],
    sourceRoot,
    nodeModulesPaths,
  });
}

describe("ImportScanner hoisted npm package module IDs", () => {
  test("maps source files of an npm-sourced Meteor package under /node_modules/meteor/<pkg>/", async () => {
    const scanner = makeScanner({
      name: "reywood:publish-composite",
      sourceRoot: "/app/node_modules/@bomshield/publish-composite",
      nodeModulesPaths: ["/app/node_modules"],
    });

    const mainFile = {
      type: "js",
      sourcePath: "lib/publish_composite.js",
      targetPath: "lib/publish_composite.js",
      data: Buffer.from("export function publishComposite() {}\n"),
      hash: "hash-main",
      absPath: "",
      absModuleId: undefined as string | undefined,
    };

    await scanner.addInputFiles([mainFile]);

    expect(mainFile.absModuleId).toBe(
      "/node_modules/meteor/reywood:publish-composite/lib/publish_composite.js",
    );
    expect(
      (scanner as unknown as { getAbsModuleId(p: string): string }).getAbsModuleId(
        "/app/node_modules/@bomshield/publish-composite/package.json",
      ),
    ).toBe("/node_modules/meteor/reywood:publish-composite/package.json");
  });

  test("maps nested dependencies inside <sourceRoot>/node_modules/ without duplicating package path", () => {
    const nestedPath =
      "/app/node_modules/@bomshield/publish-composite/node_modules/nested-dep/index.js";
    const expectedId =
      "/node_modules/meteor/reywood:publish-composite/node_modules/nested-dep/index.js";

    const ancestorOnlyScanner = makeScanner({
      name: "reywood:publish-composite",
      sourceRoot: "/app/node_modules/@bomshield/publish-composite",
      nodeModulesPaths: ["/app/node_modules"],
    });
    expect(
      (
        ancestorOnlyScanner as unknown as { getAbsModuleId(p: string): string }
      ).getAbsModuleId(nestedPath),
    ).toBe(expectedId);

    const nestedIncludedScanner = makeScanner({
      name: "reywood:publish-composite",
      sourceRoot: "/app/node_modules/@bomshield/publish-composite",
      nodeModulesPaths: [
        "/app/node_modules",
        "/app/node_modules/@bomshield/publish-composite/node_modules",
      ],
    });
    expect(
      (
        nestedIncludedScanner as unknown as { getAbsModuleId(p: string): string }
      ).getAbsModuleId(nestedPath),
    ).toBe(expectedId);
  });

  test("maps hoisted sibling dependencies under ancestor node_modules to package node_modules", () => {
    const scopedScanner = makeScanner({
      name: "reywood:publish-composite",
      sourceRoot: "/app/node_modules/@bomshield/publish-composite",
      nodeModulesPaths: ["/app/node_modules"],
    });
    const getAbsModuleId = (p: string) =>
      (
        scopedScanner as unknown as { getAbsModuleId(absPath: string): string }
      ).getAbsModuleId(p);

    expect(getAbsModuleId("/app/node_modules/lodash/index.js")).toBe(
      "/node_modules/meteor/reywood:publish-composite/node_modules/lodash/index.js",
    );
    expect(getAbsModuleId("/app/node_modules/@bomshield/other/index.js")).toBe(
      "/node_modules/meteor/reywood:publish-composite/node_modules/@bomshield/other/index.js",
    );

    const prefixScanner = makeScanner({
      name: "test:foo",
      sourceRoot: "/app/node_modules/foo",
      nodeModulesPaths: ["/app/node_modules"],
    });
    expect(
      (
        prefixScanner as unknown as { getAbsModuleId(absPath: string): string }
      ).getAbsModuleId("/app/node_modules/foo-bar/index.js"),
    ).toBe("/node_modules/meteor/test:foo/node_modules/foo-bar/index.js");
  });

  test("preserves classic Meteor package .npm/package/node_modules mapping", () => {
    const classicScanner = makeScanner({
      name: "my-pkg",
      sourceRoot: "/app/packages/my-pkg",
      nodeModulesPaths: ["/app/packages/my-pkg/.npm/package/node_modules"],
    });
    const getAbsModuleId = (p: string) =>
      (
        classicScanner as unknown as { getAbsModuleId(absPath: string): string }
      ).getAbsModuleId(p);

    expect(getAbsModuleId("/app/packages/my-pkg/main.js")).toBe(
      "/node_modules/meteor/my-pkg/main.js",
    );
    expect(
      getAbsModuleId("/app/packages/my-pkg/.npm/package/node_modules/lodash/index.js"),
    ).toBe("/node_modules/meteor/my-pkg/node_modules/lodash/index.js");
  });
});

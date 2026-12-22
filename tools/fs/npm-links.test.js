const path = require("node:path").posix;
const mockSubscribe = jest.fn();
const mockWatchFile = jest.fn();
const mockLinks = new Map();

jest.mock("@parcel/watcher", () => ({
  __esModule: true,
  default: { subscribe: mockSubscribe },
}), { virtual: true });
jest.mock("./safe-watcher-legacy", () => ({}));
jest.mock("../tool-env/profile", () => ({ Profile: (_name, fn) => fn }));
jest.mock("../tool-env/meteor-config", () => ({
  getMeteorConfig: () => ({ modern: { watcher: true, fastWatchPaths: true } }),
}));
jest.mock("./files", () => ({
  lstat: file => ({ isSymbolicLink: () => mockLinks.has(file) }),
  realpathOrNull: file => mockLinks.get(file) ?? file,
  statOrNull: () => ({ isDirectory: () => true }),
  toPosixPath: file => file,
  convertToOSPath: file => file,
  pathRelative: path.relative,
  pathJoin: path.join,
  getHomeDir: () => "/home/tester",
  inCheckout: () => false,
  watchFile: mockWatchFile,
  unwatchFile: jest.fn(),
}));

const safeWatcher = require("./safe-watcher.ts");
const active = [];
const watch = (file, callback = jest.fn()) => {
  active.push(safeWatcher.watch(file, callback));
};

beforeEach(() => {
  jest.spyOn(process, "cwd").mockReturnValue("/app");
});

afterEach(() => {
  active.splice(0).forEach(watcher => watcher.close());
  mockLinks.clear();
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

test("ignores the npm root but still polls linked packages and their files", () => {
  mockLinks.set("/app/node_modules/linked", "/workspace/linked");
  watch("/app/node_modules");
  watch("/app/node_modules/ordinary/index.js");
  watch("/app/node_modules/linked");
  watch("/app/node_modules/linked/index.js");

  expect(mockSubscribe).not.toHaveBeenCalled();
  expect(mockWatchFile.mock.calls.map(([file]) => file)).toEqual([
    "/app/node_modules/linked",
    "/app/node_modules/linked/index.js",
  ]);
});

test("forwards edits inside a scoped workspace link without polling its siblings", () => {
  const scope = "/app/node_modules/@scope";
  const link = `${scope}/linked`;
  const source = `${link}/index.ts`;
  const changed = jest.fn();
  mockLinks.set(link, "/workspace/linked");
  watch(scope);
  watch(`${scope}/linked-other`);
  watch(link);
  watch(`${scope}/linked-other/index.ts`);
  watch(source, changed);

  expect(mockSubscribe).not.toHaveBeenCalled();
  expect(mockWatchFile.mock.calls.map(([file]) => file)).toEqual([link, source]);
  const [, , notify] = mockWatchFile.mock.calls.find(([file]) => file === source);
  notify({ mtime: new Date(200) }, { mtime: new Date(100) });
  expect(changed).toHaveBeenCalledWith("change");
});

test("a scoped dependency linked into the pnpm store stays unpolled", () => {
  const installed = "/app/node_modules/@scope/installed";
  mockLinks.set(installed, "/app/node_modules/.pnpm/@scope+installed@1.0.0/node_modules/@scope/installed");
  watch(installed);
  watch(`${installed}/index.d.ts`);
  expect(mockSubscribe).not.toHaveBeenCalled();
  expect(mockWatchFile).not.toHaveBeenCalled();
});

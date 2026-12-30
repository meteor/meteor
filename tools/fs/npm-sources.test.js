const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Installed npm files can change without an individual watch notification.
jest.mock("./safe-watcher", () => ({ watch: () => ({ close() {} }) }));
jest.mock("../tool-env/profile", () => ({ Profile: (_name, fn) => fn }));
jest.mock("./files", () => ({
  pathSep: path.sep,
  pathDirname: path.dirname,
  pathIsAbsolute: path.isAbsolute,
  statOrNull: file => fs.statSync(file, { throwIfNoEntry: false }) ?? null,
  lstat: fs.lstatSync,
  readFile: fs.readFileSync,
  readBufferAsync: file => fs.promises.readFile(file),
  dependOnPath: require("optimism").dep(),
  findAppDir: () => null,
}));

const files = require("./files");
const {
  dirtyNodeModulesDirectory,
  optimisticReadFileWithHash,
  readNpmSources,
} = require("./optimistic.ts");
const { Watcher, WatchSet } = require("./watch.ts");

let appDir;
beforeEach(() => {
  appDir = fs.mkdtempSync(path.join(os.tmpdir(), "meteor-npm-sources-"));
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(appDir, { recursive: true, force: true });
});

function startWatch(file, hash, onChange) {
  const watchSet = new WatchSet();
  watchSet.addFile(file, hash);
  return new Watcher({ watchSet, onChange });
}

test.each(["index.ts", "index.d.ts"])(
  "one save to %s before watch registration requires only one rebuild",
  async name => {
    const dir = path.join(appDir, "node_modules", "pkg");
    const file = path.join(dir, name);
    const read = () => name.endsWith(".d.ts")
      ? readNpmSources([file]).then(([source]) => source)
      : optimisticReadFileWithHash(file);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, "first");
    const built = await read();
    fs.writeFileSync(file + ".new", "second");
    fs.renameSync(file + ".new", file);

    const rebuild = jest.fn();
    startWatch(file, built.hash, rebuild).stop();
    expect(rebuild).toHaveBeenCalledTimes(1);
    const next = await read();
    expect(next.contents.toString()).toBe("second");
    expect(next.hash).not.toBe(built.hash);
    startWatch(file, next.hash, rebuild).stop();
    expect(rebuild).toHaveBeenCalledTimes(1);
  },
);

test("a missing npm source at watch registration is not reused after replacement", () => {
  const dir = path.join(appDir, "node_modules", "pkg");
  const file = path.join(dir, "index.ts");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, "first");
  const built = optimisticReadFileWithHash(file);
  fs.unlinkSync(file);
  const rebuild = jest.fn();
  startWatch(file, built.hash, rebuild).stop();
  expect(rebuild).toHaveBeenCalledTimes(1);
  fs.writeFileSync(file, "replacement");
  expect(optimisticReadFileWithHash(file).contents.toString()).toBe("replacement");
});

test("an old declaration read cannot refill the cache after invalidation", async () => {
  const modules = path.join(appDir, "node_modules");
  const file = path.join(modules, "index.d.ts");
  fs.mkdirSync(modules);
  fs.writeFileSync(file, "first");
  let release;
  const read = jest.spyOn(files, "readBufferAsync").mockImplementationOnce(() => {
    const bytes = fs.readFileSync(file);
    return new Promise(resolve => { release = () => resolve(bytes); });
  });
  const pending = readNpmSources([file]);
  fs.writeFileSync(file, "second");
  files.dependOnPath.dirty(file);
  const fresh = await readNpmSources([file]);
  release();
  expect((await pending)[0].contents.toString()).toBe("first");
  expect(fresh[0]).toEqual(optimisticReadFileWithHash(file));
  expect(fresh[0].contents.toString()).toBe("second");
  expect(await readNpmSources([file])).toEqual(fresh);
  expect(read).toHaveBeenCalledTimes(2);

  fs.writeFileSync(file, "third");
  dirtyNodeModulesDirectory(modules);
  const updated = await readNpmSources([file]);
  expect(updated[0].contents.toString()).toBe("third");
  expect(updated[0].hash).not.toBe(fresh[0].hash);
  expect(updated[0]).toEqual(optimisticReadFileWithHash(file));
});

test("reports the first failed input in source order and allows retry", async () => {
  const paths = ["a.d.ts", "b.d.ts"].map(name => path.join(appDir, name));
  let failFirst;
  jest.spyOn(files, "readBufferAsync")
    .mockImplementationOnce(() => new Promise((_, reject) => { failFirst = reject; }))
    .mockRejectedValueOnce(new Error("second"));
  const pending = readNpmSources(paths);
  failFirst(new Error("first"));
  await expect(pending).rejects.toThrow("first");
  paths.forEach(file => fs.writeFileSync(file, path.basename(file)));
  const inputs = await readNpmSources(paths);
  expect(inputs.map(file => file.contents.toString())).toEqual(["a.d.ts", "b.d.ts"]);
});

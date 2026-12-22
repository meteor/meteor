const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { getToolModernConfig, shouldCache, wrapToolCompiler } = require("./tool-runtime-cache");
const { resolveModernConfig } = require("./modern-config");

const nextTurn = () => new Promise(resolve => setImmediate(resolve));
let root, source, savedEnv;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "meteor-tool-cache-"));
  source = path.join(root, "tools", "file.js");
  savedEnv = process.env;
  process.env = { ...savedEnv };
  delete process.env.METEOR_MODERN;
  delete process.env.METEOR_TOOL_ENABLE_REIFY_RUNTIME_CACHE;
});

afterEach(async () => {
  jest.restoreAllMocks();
  await nextTurn();
  process.env = savedEnv;
  fs.rmSync(root, { force: true, recursive: true });
});

test("bootstrap finds the owning app and respects independent opt-outs", () => {
  const nested = path.join(root, "imports");
  fs.mkdirSync(path.join(nested, ".meteor", "packages"), { recursive: true });
  fs.mkdirSync(path.join(root, ".meteor"));
  fs.writeFileSync(path.join(root, ".meteor", "packages"), "meteor\n");
  fs.writeFileSync(path.join(nested, "package.json"), '{"meteor":{"modern":true}}');
  jest.spyOn(process, "cwd").mockReturnValue(nested);
  expect(shouldCache()).toBe(true);
  for (const [modern, cache, copy] of [
    [undefined, true, true], [true, true, true], [false, false, false],
    [{ toolRuntimeCache: false }, false, true],
    [{ fastDependencyCopy: false }, true, false],
    [{ rustReify: false }, true, true],
  ]) {
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ meteor: { modern } }));
    expect(shouldCache()).toBe(cache);
    expect(getToolModernConfig().rustReify).toBe(modern !== false && modern?.rustReify !== false);
    expect(resolveModernConfig(modern)).toMatchObject({
      toolRuntimeCache: cache, fastDependencyCopy: copy,
    });
  }
  process.env.METEOR_MODERN = '{"toolRuntimeCache":false}';
  expect(shouldCache()).toBe(false);
  process.env.METEOR_TOOL_ENABLE_REIFY_RUNTIME_CACHE = "true";
  expect(shouldCache()).toBe(true);
  process.env.METEOR_MODERN = "true";
  process.env.METEOR_TOOL_ENABLE_REIFY_RUNTIME_CACHE = "false";
  expect(shouldCache()).toBe(false);
});

test("only identical tool inputs can bypass a later compilation", async () => {
  const identity = content => ({ content, identical: true });
  const initial = wrapToolCompiler(root, identity, "1");
  initial("plain", source);
  await nextTurn();

  const transform = content => ({ content: "compiled:" + content, identical: false });
  const warm = wrapToolCompiler(root, transform, "1");
  expect(warm("plain", source).content).toBe("plain");
  expect(warm("plain", path.join(root, "app", "file.js")).content).toBe("compiled:plain");
  expect(warm("edits", source).content).toBe("compiled:edits");
  expect(wrapToolCompiler(root, transform, "2")("plain", source).content).toBe("compiled:plain");
  await nextTurn();
  const fail = () => { throw new Error("compiler error"); };
  const reload = wrapToolCompiler(root, fail, "1");
  expect(() => reload("edits", source)).toThrow("compiler error");
});

test("corrupt and unwritable caches fall back to the compiler", async () => {
  const cache = path.join(root, ".reify-cache");
  const identity = content => ({ content, identical: true });
  wrapToolCompiler(root, identity, "1")("old", source);
  await nextTurn();
  const [file] = fs.readdirSync(cache);
  fs.appendFileSync(path.join(cache, file), "corruption");
  const compile = content => ({ content: content.toUpperCase(), identical: false });
  expect(wrapToolCompiler(root, compile, "1")("old", source).content).toBe("OLD");

  fs.rmSync(cache, { recursive: true });
  fs.writeFileSync(cache, "not a directory");
  expect(wrapToolCompiler(root, identity, "1")("ok", source).content).toBe("ok");
  await nextTurn();
  expect(fs.readFileSync(cache, "utf8")).toBe("not a directory");
});

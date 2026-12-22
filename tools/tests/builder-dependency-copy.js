import assert from "node:assert/strict";
import files from "../fs/files";
import Builder from "../isobuild/builder";
import { NodeModulesDirectory } from "../isobuild/bundler";
import { Isopack } from "../isobuild/isopack";
import NpmDiscards from "../isobuild/npm-discards";
import { MeteorConfig } from "../project-context";
import { getMeteorConfig, initMeteorConfig, setMeteorConfig } from "../tool-env/meteor-config";
import { define } from "../tool-testing/selftest";
import { host } from "../utils/archinfo";

define("builder - fast dependency copy follows modern defaults and overrides", async () => {
  const saved = getMeteorConfig();
  const override = process.env.METEOR_MODERN;
  const disabled = { fastDependencyCopy: false };
  try {
    for (const [modern, env, expected] of [
      [undefined, undefined, true],
      [true, undefined, true],
      [false, undefined, false],
      [{}, undefined, true],
      [{ watcher: false }, undefined, true],
      [disabled, undefined, false],
      [disabled, true, true],
      [true, false, false],
      [true, disabled, false],
    ]) {
      const appDirectory = files.mkdtemp("copy-config-");
      files.writeFile(files.pathJoin(appDirectory, "package.json"),
        JSON.stringify({ meteor: { modern } }));
      if (env === undefined) delete process.env.METEOR_MODERN;
      else process.env.METEOR_MODERN = JSON.stringify(env);

      const initial = initMeteorConfig(appDirectory).modern;
      assert.equal(initial.fastDependencyCopy, expected,
        JSON.stringify({ modern, env }));
      if (modern === disabled && env === undefined) assert.equal(initial.watcher, true);
      setMeteorConfig(saved);
      new MeteorConfig({ appDirectory }).get("modern");
      assert.deepEqual(getMeteorConfig().modern, initial);
    }
  } finally {
    setMeteorConfig(saved);
    if (override === undefined) delete process.env.METEOR_MODERN;
    else process.env.METEOR_MODERN = override;
  }
});

define("builder - unsupported exclusive creation uses the normal copy", async () => {
  const root = files.mkdtemp("copy-fallback-");
  const from = files.pathJoin(root, "node_modules");
  const outputPath = files.pathJoin(root, "bundle");
  files.mkdir_p(from);
  files.writeFile(files.pathJoin(from, "data"), "original");
  const builder = new Builder({ outputPath });
  await builder.init();
  const write = files.writeFile;
  let attempted = false;
  try {
    files.writeFile = (name, data, options) => {
      if (options?.flag === "wx") {
        attempted = true;
        throw Object.assign(new Error("unsupported"), { code: "ENOTSUP", syscall: "open" });
      }
      return write(name, data, options);
    };
    await builder.copyNodeModulesDirectory({ from, to: "node_modules", fastDependencyCopy: true });
  } finally {
    files.writeFile = write;
  }
  await builder.complete();
  assert.ok(attempted);
  assert.equal(files.readFile(files.pathJoin(outputPath, "node_modules/data"), "utf8"), "original");
});

define("builder - fresh dependency copies preserve files and support later rebuilds", async () => {
  const root = files.mkdtemp("copy-dependencies-");
  const outputPath = files.pathJoin(root, "bundle");
  const from = files.pathJoin(root, "node_modules");
  const pkg = files.pathJoin(from, "example");
  files.mkdir_p(pkg);
  const bytes = Buffer.from([0, 255, 13, 10]);
  files.writeFile(files.pathJoin(pkg, "data"), bytes);
  files.writeFile(files.pathJoin(pkg, "run"), "run", { mode: 0o755 });
  files.writeFile(files.pathJoin(pkg, "discard"), "discard");
  files.writeFile(files.pathJoin(pkg, "replaced"), "old");
  files.writeFile(files.pathJoin(pkg, "vanish"), "gone");
  const npmDiscards = new NpmDiscards();
  npmDiscards.merge({ example: ["/discard"] });
  const options = { from, to: "node_modules", npmDiscards, fastDependencyCopy: true };
  const builder = new Builder({ outputPath });
  await builder.init();
  await builder.copyNodeModulesDirectory({
    ...options,
    filter(path) {
      // Simulate npm replacing a source between traversal and copying.
      if (files.pathBasename(path) === "vanish") files.unlink(path);
      if (files.pathBasename(path) === "replaced") {
        files.unlink(path);
        files.mkdir(path);
      }
      return true;
    },
  });
  await builder.complete();
  const dest = files.pathJoin(outputPath, "node_modules/example");
  assert.deepEqual(files.readdir(dest).sort(), ["data", "run"]);
  assert.deepEqual(files.readFile(files.pathJoin(dest, "data")), bytes);
  if (process.platform !== "win32") {
    assert.equal(files.stat(files.pathJoin(dest, "run")).mode & 0o777, 0o777 & ~process.umask());
    assert.equal(files.stat(files.pathJoin(dest, "data")).mode & 0o777, 0o666 & ~process.umask());
  }
  assert.equal(Object.keys(builder.writtenHashes).length, 0);

  files.writeFile(files.pathJoin(pkg, "data"), "changed");
  const rebuild = new Builder({ outputPath, previousBuilder: builder, forceInPlaceBuild: true });
  await rebuild.init();
  await rebuild.copyNodeModulesDirectory(options);
  await rebuild.complete();
  assert.ok(rebuild.writtenHashes["node_modules/example/data"]);
  assert.equal(files.readFile(files.pathJoin(dest, "data"), "utf8"), "changed");
});

define("builder - stripped scoped addons do not make a runtime package nonportable", async () => {
  const sourceRoot = files.mkdtemp("runtime-dependencies-");
  const sourcePath = files.pathJoin(sourceRoot, "node_modules");
  const scope = files.pathJoin(sourcePath, "@example");
  for (const name of ["compiler-native-x64", "runtime"]) {
    const dir = files.pathJoin(scope, name);
    files.mkdir_p(dir);
    files.writeFile(files.pathJoin(dir, "package.json"), JSON.stringify({ name }));
  }
  files.writeFile(files.pathJoin(scope, "compiler-native-x64", "addon.node"), "");
  files.writeFile(files.pathJoin(scope, "runtime", "index.js"), "exports.value = 42;");

  const npmDiscards = new NpmDiscards();
  npmDiscards.merge({ "@example": ["/compiler-native-"] });
  const options = { packageName: "example", sourceRoot, sourcePath };
  const full = new NodeModulesDirectory(options);
  const runtime = new NodeModulesDirectory({ ...options, npmDiscards });
  assert.equal(full.isPortable(), false);
  assert.equal(runtime.isPortable(), true);
  assert.equal(full.isPortable(), false);
  assert.equal(full.isPortable({ forWeb: true }), false);
  assert.equal(runtime.isPortable({ forWeb: true }), true);

  const outputPath = files.pathJoin(sourceRoot, "bundle");
  const builder = new Builder({ outputPath });
  await builder.init();
  await builder.copyNodeModulesDirectory({ from: sourcePath, to: "node_modules", npmDiscards });
  await builder.complete();
  assert.deepEqual(files.readdir(files.pathJoin(outputPath, "node_modules/@example")), ["runtime"]);
});

define("builder - keep browser polyfills with npm install scripts", async () => {
  const sourceRoot = files.mkdtemp("browser-dependencies-");
  const sourcePath = files.pathJoin(sourceRoot, "node_modules");
  const pkg = files.pathJoin(sourcePath, "polyfills");
  files.mkdir_p(pkg);
  files.writeFile(files.pathJoin(pkg, "package.json"), JSON.stringify({
    name: "polyfills",
    scripts: { postinstall: "node postinstall.js" },
  }));
  files.writeFile(files.pathJoin(pkg, "index.js"), "exports.Map = Map;");
  const modules = new NodeModulesDirectory({ packageName: "example", sourceRoot, sourcePath });

  // A cached server rebuild decision must not hide JS polyfills on the web.
  assert.equal(modules.isPortable(), false);
  assert.equal(modules.isPortable({ forWeb: true }), true);
  assert.equal(modules.isPortable(), false);
});

define("builder - browser unibuilds omit server-only npm directories", async () => {
  const pkg = new Isopack();
  pkg.name = "example";
  const sourceRoot = files.mkdtemp("server-only-dependencies-");
  const sourcePath = files.pathJoin(sourceRoot, "node_modules");
  const server = new NodeModulesDirectory({ packageName: pkg.name, sourceRoot, sourcePath });
  const npmDirsToCopy = Object.create(null);
  const common = { kind: "main", uses: [], declaredExports: [], resources: [] };

  // The compiler withholds nonportable npm dependencies from web targets.
  pkg.addUnibuild({
    ...common,
    arch: host(),
    nodeModulesDirectories: { [sourcePath]: server },
  });
  const os = await pkg.getUnibuildAtArch("os").toJSON({ npmDirsToCopy });
  assert.equal(os.node_modules, "npm/node_modules");
  for (const arch of ["web.browser", "web.browser.legacy"]) {
    pkg.addUnibuild({ ...common, arch });
    const web = await pkg.getUnibuildAtArch(arch).toJSON({ npmDirsToCopy });
    assert.ok(!("node_modules" in web));
  }
  assert.deepEqual(Object.keys(npmDirsToCopy), [sourcePath]);

  // An exact generic match still takes precedence over the host fallback.
  pkg.addUnibuild({ ...common, arch: "os" });
  assert.equal(pkg.getUnibuildAtArch("os").arch, "os");
  assert.equal(pkg.getUnibuildAtArch(host()).arch, host());
});

define("builder - fast dependency copies keep the existing overwrite order", async () => {
  const root = files.mkdtemp("copy-overlap-");
  const outputPath = files.pathJoin(root, "bundle");
  const builder = new Builder({ outputPath });
  await builder.init();
  for (const [name, alias] of [["first", "Case"], ["second", "case"]]) {
    const from = files.pathJoin(root, name);
    files.mkdir_p(from);
    files.writeFile(files.pathJoin(from, "shared"), name);
    files.writeFile(files.pathJoin(from, alias), name);
    await builder.copyNodeModulesDirectory({ from, to: "node_modules", fastDependencyCopy: true });
  }
  await builder.complete();
  const read = name => files.readFile(files.pathJoin(outputPath, "node_modules", name), "utf8");
  assert.equal(read("shared"), "second");
  assert.equal(read("case"), "second");
  const caseSensitive = !files.exists(files.pathJoin(root, "first", "case"));
  assert.equal(read("Case"), caseSensitive ? "first" : "second");
});

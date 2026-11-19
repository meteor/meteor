var selftest = require('../tool-testing/selftest.js');
var Sandbox = selftest.Sandbox;
var files = require('../fs/files');

selftest.define("reset - clean cache vs database", async function () {
  var s = new Sandbox();
  await s.init();

  function shouldIncludeDb(sandbox, only) {
    var cacheFiles = sandbox.readDir('.meteor/local');
    if (!cacheFiles) return false;
    if (!only) return cacheFiles.includes('db');
    return cacheFiles.length === 1 && cacheFiles.includes('db');
  }

  var run;

  await s.createApp("myresetapp", "standard-app");
  s.cd("myresetapp");
  selftest.expectTrue(!shouldIncludeDb(s));

  run = s.run("run");
  await run.read("=> Started MongoDB", false);
  selftest.expectTrue(shouldIncludeDb(s));
  await run.stop();

  run = s.run("reset");
  run.waitSecs(5);
  await run.expectExit(0);
  selftest.expectTrue(shouldIncludeDb(s, true));

  run = s.run("reset", "--db");
  run.waitSecs(5);
  await run.expectExit(0);
  selftest.expectTrue(!shouldIncludeDb(s));
});

selftest.define("rm_recursive_async - glob: false does not expand the path", async function () {
  const dir = files.mkdtemp();
  files.mkdir_p(files.pathJoin(dir, "app"));
  files.mkdir_p(files.pathJoin(dir, "outside"));
  files.writeFile(files.pathJoin(dir, "outside/keep.txt"), "keep");

  // As a glob, "app/{..,x}/outside" matches the sibling "outside" directory.
  await files.rm_recursive_async(files.pathJoin(dir, "app/{..,x}/outside"), { glob: false });

  selftest.expectTrue(files.exists(files.pathJoin(dir, "outside/keep.txt")));
});

selftest.define("reset - only removes Rspack contexts inside the app", async function () {
  const s = new Sandbox();
  await s.init();

  // The last two cases use links like "x/s/..", which fs.realpathSync resolves
  // to app/x while the OS follows x/s first. The x/ and y/ dirs are decoys at
  // the place fs.realpathSync points to.
  const cases = [
    { chunksContext: "../outside" },
    { chunksContext: "." },
    { chunksContext: ".meteor" },
    { chunksContext: ".meteor/local/db" },
    { chunksContext: ".METEOR/LOCAL/DB" },
    { chunksContext: ".*" },
    { chunksContext: "outside", links: { public: ".." } },
    { chunksContext: "loop", links: { loop: "loop" } },
    { chunksContext: "data", dirs: ["data"], links: { ".meteor/local/db": "../../data" } },
    {
      chunksContext: "up/outside",
      dirs: ["x/outside"],
      links: { "x/s": "..", up: "x/s/.." },
    },
    {
      chunksContext: "local/db",
      dirs: ["y/.meteor/local/db"],
      links: { "y/s": "../.meteor", local: "y/s/../.meteor/local" },
    },
  ];

  for (const [i, { chunksContext, dirs = [], links = {} }] of cases.entries()) {
    const app = `app${i}`;
    await s.createApp(app, "empty", { dontPrepareApp: true });
    for (const dir of ["outside", `${app}/.meteor/local`, `${app}/build`]
      .concat(dirs.map((dir) => `${app}/${dir}`))) {
      files.mkdir_p(files.pathJoin(s.home, dir));
    }
    for (const [link, target] of Object.entries(links)) {
      files.symlink(target, files.pathJoin(s.home, app, link));
    }
    files.mkdir_p(files.pathJoin(s.home, app, ".meteor/local/db"));
    s.write("outside/keep.txt", "outside");
    s.write(`${app}/.meteor/local/db/keep.txt`, "db");
    s.write(`${app}/build/main.js`, "build");
    s.write(`${app}/package.json`, JSON.stringify({
      meteor: { buildContext: "build", chunksContext },
    }));

    await s.cd(app, async () => {
      const run = s.run("reset");
      run.waitSecs(30);
      await run.expectExit(0);
    });

    await selftest.expectEqual({
      chunksContext,
      outside: s.read("outside/keep.txt"),
      db: s.read(`${app}/.meteor/local/db/keep.txt`),
      app: s.read(`${app}/.meteor/packages`) !== null,
      build: s.read(`${app}/build/main.js`),
    }, {
      chunksContext,
      outside: "outside",
      db: "db",
      app: true,
      build: null,
    });
  }
});

selftest.define("reset - removes a context whose name starts with two dots", async function () {
  const s = new Sandbox();
  await s.init();

  await s.createApp("app", "empty", { dontPrepareApp: true });
  s.cd("app");
  s.mkdir("..build");
  s.write("..build/main.js", "build");
  s.write("package.json", JSON.stringify({ meteor: { buildContext: "..build" } }));

  const run = s.run("reset");
  run.waitSecs(30);
  await run.expectExit(0);
  await selftest.expectEqual(s.read("..build/main.js"), null);
});

selftest.define("reset - does not delete through links that leave the app", async function () {
  const s = new Sandbox();
  await s.init();

  // Each case runs in its own c<i> dir that holds app/, sibling/ and the
  // files that must survive. Paths are relative to c<i>. In the x/s/.. case,
  // fs.realpathSync resolves the link to the decoy at app/x/outside, but the
  // OS follows x/s first and reaches c<i>/outside.
  const cases = [
    {
      links: { "app/.meteor/local": "../../outside" },
      keep: ["outside/keep.txt"],
      exit: 1,
    },
    {
      links: { "app/x/s": "..", "app/.meteor/local": "../x/s/../outside" },
      plant: { "app/x/outside/keep.txt": "decoy" },
      keep: ["outside/keep.txt"],
      exit: 1,
    },
    {
      links: { "app/.meteor/local": ".." },
      keep: ["app/.meteor/packages"],
      exit: 1,
    },
    {
      links: { "app/.meteor": "../sibling/.meteor" },
      keep: ["sibling/.meteor/local/build/main.js"],
      exit: 1,
    },
    {
      links: { "app/.meteor": "../sibling/.meteor" },
      args: ["--db"],
      keep: ["sibling/.meteor/local/db/keep.txt"],
      exit: 1,
    },
    {
      links: { "app/.meteor/local-ci": "../../outside" },
      env: () => ({ METEOR_LOCAL_DIR: ".meteor/local-ci" }),
      keep: ["outside/keep.txt"],
      exit: 1,
    },
    {
      links: { alias: ".", "app/.meteor/local-ci": "../../outside" },
      env: (root) => ({
        METEOR_LOCAL_DIR: files.pathJoin(root, "alias/app/.meteor/local-ci"),
      }),
      keep: ["outside/keep.txt"],
      exit: 1,
    },
    {
      links: { "app/node_modules": ".." },
      keep: [".cache/meteor/keep.txt"],
      gone: ["app/.meteor/local/build/main.js"],
      exit: 0,
    },
    {
      links: { "app/.meteor/local": "../node_modules/.cache/meteor" },
      plant: {
        "app/node_modules/.cache/meteor/build/main.js": "build",
        "app/node_modules/.cache/meteor/db/keep.txt": "db",
      },
      keep: ["app/node_modules/.cache/meteor/db/keep.txt"],
      gone: ["app/node_modules/.cache/meteor/build/main.js"],
      exit: 0,
    },
    {
      links: { "app/.meteor/local": "../local-real" },
      plant: {
        "app/local-real/build/main.js": "build",
        "app/local-real/db/keep.txt": "db",
      },
      keep: ["app/local-real/db/keep.txt"],
      gone: ["app/local-real/build/main.js"],
      exit: 0,
    },
    {
      links: { "app/node_modules/.cache": "../../outside" },
      plant: { "outside/meteor/keep.txt": "outside" },
      keep: ["outside/meteor/keep.txt"],
      gone: ["app/.meteor/local/build/main.js"],
      exit: 0,
    },
    {
      links: {
        "app/.meteor/local/db": "../../store/meteor",
        "app/node_modules/.cache": "../store",
      },
      plant: { "app/store/meteor/keep.txt": "db" },
      keep: ["app/store/meteor/keep.txt"],
      gone: ["app/.meteor/local/build/main.js"],
      exit: 0,
    },
  ];

  for (const [i, testCase] of cases.entries()) {
    const {
      links, plant = {}, env = () => ({}), args = [], keep = [], gone = [], exit,
    } = testCase;
    const dir = `c${i}`;
    const root = files.pathJoin(s.home, dir);

    const planted = {
      "outside/keep.txt": "outside",
      ".cache/meteor/keep.txt": "cache",
      "app/node_modules/.cache/meteor/keep.txt": "cache",
      "app/_build/main.js": "build",
    };
    for (const app of ["app", "sibling"]) {
      await s.createApp(`${dir}/${app}`, "empty", { dontPrepareApp: true });
      planted[`${app}/.meteor/local/build/main.js`] = "build";
      planted[`${app}/.meteor/local/db/keep.txt`] = "db";
    }
    for (const [file, contents] of Object.entries({ ...planted, ...plant })) {
      files.mkdir_p(files.pathDirname(files.pathJoin(root, file)));
      s.write(`${dir}/${file}`, contents);
    }
    for (const [link, target] of Object.entries(links)) {
      const linkPath = files.pathJoin(root, link);
      await files.rm_recursive(linkPath);
      files.symlink(target, linkPath);
    }

    const envVars = env(root);
    for (const [name, value] of Object.entries(envVars)) s.set(name, value);
    let run;
    await s.cd(`${dir}/app`, async () => {
      run = s.run("reset", ...args);
      run.waitSecs(30);
      await run.expectExit();
    });
    for (const name of Object.keys(envVars)) s.unset(name);

    // A refused reset deletes nothing, not even the caches inside the app.
    const mustKeep = exit === 0 ? keep : [
      ...keep, "app/node_modules/.cache/meteor/keep.txt", "app/_build/main.js",
    ];
    await selftest.expectEqual({
      links,
      args,
      exit: run.exitStatus.code,
      deleted: mustKeep.filter((file) => s.read(`${dir}/${file}`) === null),
      kept: gone.filter((file) => s.read(`${dir}/${file}`) !== null),
    }, {
      links,
      args,
      exit,
      deleted: [],
      kept: [],
    });
    if (exit !== 0) {
      await run.matchErr("which is not inside the app");
    }
  }
});

selftest.define("reset - cleans METEOR_LOCAL_DIR", async function () {
  const s = new Sandbox();
  await s.init();

  await s.createApp("app", "empty", { dontPrepareApp: true });

  // An absolute dir outside the app, and a dir inside the app whose name
  // starts with "..".
  const cases = [
    { dir: "local", value: files.pathJoin(s.home, "local") },
    { dir: "app/..local", value: "..local" },
  ];

  for (const { dir, value } of cases) {
    for (const sub of ["build", "db"]) {
      files.mkdir_p(files.pathJoin(s.home, dir, sub));
    }
    s.write(`${dir}/build/main.js`, "build");
    s.write(`${dir}/db/keep.txt`, "db");
    s.set("METEOR_LOCAL_DIR", value);

    const reset = async (...args) => {
      await s.cd("app", async () => {
        const run = s.run("reset", ...args);
        run.waitSecs(30);
        await run.expectExit(0);
      });
      return {
        value,
        build: s.read(`${dir}/build/main.js`),
        db: s.read(`${dir}/db/keep.txt`),
      };
    };

    await selftest.expectEqual(await reset(), { value, build: null, db: "db" });
    await selftest.expectEqual(await reset("--db"), { value, build: null, db: null });
  }
});

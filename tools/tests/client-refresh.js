import * as selftest from '../tool-testing/selftest.js';

selftest.define("server edit during a client rebuild", async () => {
  const s = new selftest.Sandbox();
  await s.init();
  await s.createApp("myapp", "client-refresh");
  s.cd("myapp");

  // Hold a client-only build open so the server edit lands during bundling.
  s.mkdir("packages/slow-client");
  s.append(".meteor/packages", "\nslow-client\n");
  s.write("packages/slow-client/package.js", `
    Package.registerBuildPlugin({ name: "slowClient", sources: ["plugin.js"] });
    Package.onUse(api => api.use("isobuild:compiler-plugin@1.0.0"));
  `);
  s.write("packages/slow-client/plugin.js", `
    Plugin.registerCompiler({ extensions: ["slow"] }, () => ({
      async processFilesForTarget(files) {
        for (const file of files) {
          if (file.getContentsAsString() === "rebuild") {
            console.log("Client compiler started");
            await new Promise(resolve => setTimeout(resolve, 1500));
          }
          file.addAsset({ path: "version.txt", data: file.getContentsAsString() });
        }
      }
    }));
  `);
  s.write("client/version.slow", "initial");
  const run = s.run();
  run.waitSecs(60);
  await run.match("/server/main.js 0");
  await run.match("Started your app");

  s.write("client/version.slow", "rebuild");
  await run.match("Client compiler started");
  increment(s, "server/main.js");
  await run.match("/server/main.js 1");
  await run.match("Meteor server restarted");
  await run.stop();
});

// Runs on its own port to check that the restart message names it.
selftest.define("client refresh for package code", () => testHelper({
  client: {
    path: "packages/test-package/client.js",
    id: "/node_modules/meteor/test-package/client.js",
  },
  server: {
    path: "packages/test-package/server.js",
    id: "/node_modules/meteor/test-package/server.js",
  },
  both: {
    path: "packages/test-package/both.js",
    id: "/node_modules/meteor/test-package/both.js",
  },
}, "21000"));

selftest.define("client refresh for application code", () => testHelper({
  client: {
    path: "client/main.js",
    id: "/client/main.js",
  },
  server: {
    path: "server/main.js",
    id: "/server/main.js",
  },
  both: {
    path: "imports/both.js",
    id: "/imports/both.js",
  },
}));

selftest.define("client refresh for non-npm node_modules", () => testHelper({
  client: {
    path: "client/main.js",
    id: "/client/main.js",
  },
  server: {
    path: "server/main.js",
    id: "/server/main.js",
  },
  both: {
    path: "imports/node_modules/some-package/index.js",
    id: "/imports/node_modules/some-package/index.js",
  },
}));

async function testHelper(pathsAndIds, port) {
  const s = new selftest.Sandbox();
  await s.init();

  await s.createApp("myapp", "client-refresh");
  s.cd("myapp");

  let run = port ? s.run("--port", port) : s.run();
  await run.match("Started proxy");
  run.waitSecs(15);

  await run.match(pathsAndIds.both.id + " 0");
  await run.match(pathsAndIds.server.id + " 0");

  function checkClientRefresh() {
    return run.match("Client modified -- refreshing");
  }

  async function checkServerRestart(counts) {
    await run.match("Server modified -- restarting");
    if (typeof counts.both === "number") {
      await run.match(pathsAndIds.both.id + " " + counts.both);
    }
    if (typeof counts.server === "number") {
      await run.match(pathsAndIds.server.id + " " + counts.server);
    }
    await run.match(port
      ? `Meteor server restarted at http://localhost:${port}/`
      : "Meteor server restarted");
  }

  increment(s, pathsAndIds.client.path);
  await checkClientRefresh();

  increment(s, pathsAndIds.server.path);
  await checkServerRestart({
    both: 0,
    server: 1,
  });

  increment(s, pathsAndIds.both.path);
  await checkServerRestart({
    both: 1,
    server: 1,
  });

  increment(s, pathsAndIds.client.path);
  await checkClientRefresh();

  s.write(
    pathsAndIds.server.path,
    // Comment out the import of ./both in the server file:
    s.read(pathsAndIds.server.path).replace(/\bimport\b/, '//import'),
  );
  await checkServerRestart({
    server: 1,
  });

  increment(s, pathsAndIds.server.path);
  await checkServerRestart({
    server: 2,
  });

  increment(s, pathsAndIds.both.path);
  await checkClientRefresh();

  increment(s, pathsAndIds.client.path);
  await checkClientRefresh();

  s.write(
    pathsAndIds.server.path,
    // Uncomment the import of ./both in the server file:
    s.read(pathsAndIds.server.path).replace(/\/\/import\b/, 'import'),
  );
  await checkServerRestart({
    both: 2,
    server: 2,
  });

  increment(s, pathsAndIds.both.path);
  await checkServerRestart({
    both: 3,
    server: 2,
  });

  increment(s, pathsAndIds.server.path);
  await checkServerRestart({
    both: 3,
    server: 3,
  });

  increment(s, pathsAndIds.client.path);
  await checkClientRefresh();
}

function increment(s, path) {
  s.write(path, s.read(path).replace(
    /module.id, (\d+)/,
    (match, n) => `module.id, ${ ++n }`,
  ));
}

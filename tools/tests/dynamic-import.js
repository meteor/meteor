var selftest = require('../tool-testing/selftest.js');
var Sandbox = selftest.Sandbox;

selftest.define("dynamic import(...) in development", async function () {
  const s = new Sandbox();
  await s.init();

  await s.createApp("dynamic-import-test-app-devel", "dynamic-import");
  await s.cd("dynamic-import-test-app-devel", run.bind(s, false));
});

selftest.define("dynamic import(...) in production", async function () {
  const s = new Sandbox();
  await s.init();

  await s.createApp("dynamic-import-test-app-prod", "dynamic-import");
  await s.cd("dynamic-import-test-app-prod", run.bind(s, true));
});

async function run(isProduction) {
  const sandbox = this;
  const args = [
    "test",
    "--once",
    "--full-app",
    "--driver-package", "meteortesting:mocha"
  ];

  // For meteortesting:mocha to work we must set test broswer driver
  // See https://github.com/meteortesting/meteor-mocha
  sandbox.set("TEST_BROWSER_DRIVER", "puppeteer");

  if (isProduction) {
    sandbox.set("NODE_ENV", "production");
    args.push("--production");
  } else {
    sandbox.set("NODE_ENV", "development");
  }

  const run = sandbox.run(...args);

  run.waitSecs(90);
  await run.match("App running at");
  await run.match("SERVER FAILURES: 0");
  await run.match("CLIENT FAILURES: 0");
  run.waitSecs(30);
  await run.expectExit(0);
}

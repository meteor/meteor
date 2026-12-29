var selftest = require('../tool-testing/selftest.js');
var testUtils = require('../tool-testing/test-utils.js');
var Sandbox = selftest.Sandbox;

// XXX: There is currently no cleanup function in self-test, but it would be
// nice to have.

// Unauthorized users cannot deploy to Galaxy.
selftest.define('unauthorized deploy', ['galaxy'], async function () {
  var sandbox = new Sandbox;
  await sandbox.init();
  // This is the test user. The test user is not currently authorized to deploy
  // to Galaxy. Sorry, test user! :( Hopefully, someday.
  await testUtils.login(sandbox, 'test', 'testtest');

  var appName = testUtils.randomAppName();
  await sandbox.createApp(appName, 'empty');
  sandbox.cd(appName);
  var run = sandbox.run("deploy", appName);
  run.waitSecs(90);
  await run.matchErr("Error deploying");
  await run.matchErr("is not authorized");
  await run.expectExit(1);
});

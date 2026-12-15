var selftest = require('../tool-testing/selftest.js');
var Sandbox = selftest.Sandbox;
var files = require('../fs/files');
import { pathToFileURL } from 'url';
var _ = require('underscore');

// Given a sandbox, that has the app as its currend cwd, read the versions file
// and read the plugins list.
//
// sand: a sandbox, that has the main app directory as its cwd.
var getCordovaPluginsList = async function(sand) {
  var androidJsonPath = files.pathJoin(
    sand.cwd,
    '.meteor',
    'local',
    'cordova-build',
    'plugins',
    'android.json'
  );
  if (!files.exists(androidJsonPath)) {
    return [];
  }
  var metadata = JSON.parse(files.readFile(androidJsonPath, 'utf8'));
  return Object.keys(metadata.installed_plugins || {}).sort();
}

// Given a sandbox, that has the app as its currend cwd, read the versions file
// and check that it contains the plugins that we are looking for. We don't
// check the order, we just want to make sure that the right dependencies are
// in.
//
// sand: a sandbox, that has the main app directory as its cwd.
// plugins: an array of plugins in order.
var checkCordovaPlugins = selftest.markStack(async function(sand, plugins) {
  var cordovaPlugins = await getCordovaPluginsList(sand);

  plugins = _.clone(plugins).sort();

  var i = 0;
  for (const pline of cordovaPlugins) {
    if (!pline || pline === '') {
      return;
    }
    // XXX should check for the version as well?
    await selftest.expectEqual(pline, plugins[i]);
    i++;
  }
  await selftest.expectEqual(plugins.length, i);
});

// Like the function above but only looks if a certain plugin is on the list
var checkCordovaPluginExists = selftest.markStack(async function(sand, plugin) {
  var cordovaPlugins = await getCordovaPluginsList(sand);
  await selftest.expectTrue(cordovaPlugins.includes(plugin));
});

// Given a sandbox, that has the app as its cwd, read the cordova plugins
// file and check that it contains exactly the plugins specified, in order.
//
// sand: a sandbox, that has the main app directory as its cwd.
// plugins: an array of plugins in order. Plugins can be of the form:
//
//    standard-app-plugins (ie: name), in which case this will match any
//    version of that plugin as long as it is included.
//
//    awesome-plugin@1.0.0 (ie: name@version) to match that name at that
//    version explicitly. This is for plugins that we included at a specific
//    version.
var checkUserPlugins = async function(sand, plugins) {
  var lines = sand.read(".meteor/cordova-plugins").split("\n");
  var depend = {};
  _.each(lines, function(line) {
    if (!line) {
      return;
    }
    // plugins are stored of the form foo@1.0.0, so this should give us an
    // array [foo, 1.0.0].
    var split = line.split('@');
    var plugins = split[0];
    depend[plugins] = split[1];
  });
  var i = 0;

  for (const plugin of plugins) {
    var split = plugin.split('@');
    if (split.length > 1) {
      await selftest.expectEqual(depend[split[0]], split[1]);
    } else {
      var exists = _.has(depend, split[0]);
      await selftest.expectEqual(exists, true);
    }
    i++;
  }
  await selftest.expectEqual(plugins.length, i);
};

var startAppOnAndroidEmulator = async function (s) {
  var run = s.run("run", "android");
  // Building and running the app on the Android Emulator can take a long time.
  run.waitSecs(60);
  await run.match("Started app on Android Emulator");
  return run;
}

var addPlatform = async function (s, platform) {
  var run = s.run("add-platform", "android");
  // Cordova may need to download cordova-android if it's not already
  // cached (in ~/.cordova).
  run.waitSecs(30);
  await run.match("added platform");
}

// Add plugins to an app. Change the contents of the plugins and their
// dependencies, make sure that the app still refreshes.
selftest.define("change cordova plugins", ["cordova"], async function () {
  var s = new Sandbox();
  await s.init();

  var run;

  // Starting a run
  await s.createApp("myapp", "package-tests");
  s.cd("myapp");
  run = s.run();
  await run.match("myapp");
  await run.match("proxy");
  await run.match("your app");
  await run.match("running at");
  await run.match("localhost");

  // Add a local package contains-cordova-plugin.
  s.write(".meteor/packages", "meteor-base \n contains-cordova-plugin");
  await run.match("restarted");

  // Change something in the plugin.
  s.cp('packages/contains-cordova-plugin/package2.js', 'packages/contains-cordova-plugin/package.js');
  await run.match("restarted");

  // Introduce an error.
  s.cp('packages/contains-cordova-plugin/package3.js', 'packages/contains-cordova-plugin/package.js');
  await run.match("valid version");

  // Fix the error.
  s.cp('packages/contains-cordova-plugin/package2.js', 'packages/contains-cordova-plugin/package.js');
  await run.match("restarted");
});

// Add plugins through the command line, and make sure that the correct set of
// changes is reflected in .meteor/packages, .meteor/versions and list
selftest.define("add cordova plugins", ["slow", "cordova"], async function () {
  var s = new Sandbox();
  await s.init();

  var run;

  // Starting a run
  await s.createApp("myapp", "package-tests");
  s.cd("myapp");
  s.set("METEOR_OFFLINE_CATALOG", "t");

  run = s.run("remove", "meteor-base");
  await run.match("removed");

  run = s.run("run", "android");
  await run.matchErr("Please add the Android platform to your project first");
  await run.match("meteor add-platform ");

  run = await addPlatform(s, 'android');

  run = s.run("add", "cordova:cordova-plugin-camera@1.2.0");
  await run.match("Added Cordova plugin cordova-plugin-camera");
  await run.expectExit(0);

  run = s.run("add", "cordova:cordova-plugin-file");
  await run.matchErr("exact version");
  await run.expectExit(1);

  // The current behavior doesn't fail if a plugin is not in the registry until
  // build time.
  run = s.run("add", "cordova:foo@1.0.0");
  await run.match("Added Cordova plugin foo");
  await run.expectExit(0);

  run = s.run("remove", "cordova:foo");
  await run.match("Removed Cordova plugin foo");
  await run.expectExit(0);

  await checkUserPlugins(s, ["cordova-plugin-camera"]);

  run = s.run("add", "contains-cordova-plugin");
  await run.match("added,");
  await run.match("contains a cordova plugin");
  await run.expectExit(0);

  await checkUserPlugins(s, ["cordova-plugin-camera"]);

  run = s.run("list");
  await run.match("cordova-plugin-camera");

  run = s.run("list-platforms");
  await run.match("android");

  run = s.run("build", '../a', "--server", "localhost:3000");
  run.waitSecs(60);
  await run.expectExit(0);

  await checkCordovaPlugins(s, ["cordova-plugin-camera",
    "com.phonegap.plugins.facebookconnect"]);

  // Remove a plugin
  run = s.run("remove", "contains-cordova-plugin");
  await run.match("removed");

  run = s.run("build", '../a', "--server", "localhost:3000");
  run.waitSecs(60);
  await run.expectExit(0);

  run = s.run("remove", "cordova:cordova-plugin-camera");
  await run.match("Removed");
  await run.expectExit(0);

  run = s.run("build", '../a', "--server", "localhost:3000");
  run.waitSecs(60);
  await run.expectExit(0);

  await checkCordovaPlugins(s, []);

  run = s.run("add", "cordova:cordova-plugin-device@1.0.1");
  await run.match("Added");
  await run.expectExit(0);

  run = s.run("build", '../a', "--server", "localhost:3000");
  run.waitSecs(60);
  await run.expectExit(0);
  await checkCordovaPlugins(s, ["cordova-plugin-device"]);

  run = s.run("remove", "cordova:cordova-plugin-device");
  await run.match("Removed");
  await run.expectExit(0);

  run = s.run("add", "cordova:com.example.plugin@file://");
  await run.matchErr("exact version");
  await run.expectExit(1);

  run = s.run("add", "cordova:com.example.plugin@file://../../plugin_directory");
  await run.match("Added Cordova plugin com.example.plugin");
  await run.expectExit(0);

  await checkUserPlugins(s, ["com.example.plugin"]);

  // This should fail because the plugin does not exists at the specified path.
  run = s.run("build", '../a', "--server", "localhost:3000");
  run.waitSecs(30);
  await run.expectExit(1);

  await checkCordovaPlugins(s, []);

  // Add a package with Cordova.depends with local plugin (added from path)
  run = s.run("add", "empty-cordova-plugin");
  await run.match("added,");
  await run.match("contains an empty cordova plugin");
  await run.expectExit(0);
});

selftest.define("remove cordova plugins", ['cordova'], async function () {
  var s = new Sandbox();
  await s.init();

  var run;

  await s.createApp("myapp", "package-tests");
  s.cd("myapp");
  run = s.run("add", "cordova:cordova-plugin-camera@0.3.0");
  await run.expectExit(0);

  await checkUserPlugins(s, ["cordova-plugin-camera"]);

  // Removing a plugin that hasn't been added should say that it isn't
  // in this project.
  run = s.run("remove", "cordova:blahblah");
  await run.matchErr("not in this project");
  run.forbidAll("Removed");
  await run.expectExit(1);

  run = s.run("remove", "cordova:blahblah",
              "cordova:cordova-plugin-camera");
  await run.matchErr("not in this project");
  await run.match("Removed");
  await run.expectExit(1);
  await checkUserPlugins(s, []);

  run = s.run("add", "cordova:com.example.plugin@file://../../plugin_directory");
  await run.match("Added Cordova plugin com.example.plugin");
  await run.expectExit(0);
  await checkUserPlugins(s, ["com.example.plugin"]);

  run = s.run("remove", "cordova:com.example.plugin");
  await run.match("Removed");
  await run.expectExit(0);
  await checkUserPlugins(s, []);

});

selftest.define("meteor exits when cordova platforms it is currently running \
are removed", ["slow", "cordova"], async function () {
  var s = new Sandbox();
  await s.init();

  var run;

  await s.createApp("myapp", "package-tests");
  s.cd("myapp");

  await addPlatform(s, "android");

  run = await startAppOnAndroidEmulator(s);

  // Remove a platform via command line
  platformRun = s.run("remove-platform", "android");
  await platformRun.match("removed platform");

  run.waitSecs(60);
  await run.matchErr("Your app's platforms have changed");
  await run.matchErr("Restart meteor");
  await run.expectExit(254);

  await addPlatform(s, "android");

  // Remove a platform in .meteor/platforms
  run = await startAppOnAndroidEmulator(s);

  platforms = s.read(files.pathJoin(".meteor", "platforms"));
  platforms = platforms.replace(/android/g, "");
  s.write(files.pathJoin(".meteor", "platforms"), platforms);

  run.waitSecs(60);
  await run.matchErr("Your app's platforms have changed");
  await run.matchErr("Restart meteor");
  await run.expectExit(254);
});

selftest.define("meteor reinstalls only local cordova plugins on consecutive builds/runs", ["slow", "cordova"], async function () {
  var s = new Sandbox();
  await s.init();

  var run;

  await s.createApp("myapp", "package-tests");
  s.cd("myapp");

  run = await addPlatform(s, 'android');

  var
    pluginPath          = '../cordova local #100%',
    pluginSource        = "packages/empty-cordova-plugin/plugin",
    androidPluginSource = ".meteor/local/cordova-build/platforms/android/app/src/main/java";
  const absolutePluginPath = files.convertToOSPath(
    files.pathResolve(s.cwd, pluginPath)
  );
  const pluginUrl = pathToFileURL(absolutePluginPath).href;
  const legacyPluginUrl = `file://${absolutePluginPath}`;


  // Copy fake Cordova plugin to a path requiring file URL encoding.
  s.mkdir(pluginPath);
  s.cp(pluginSource + '/package.json', pluginPath + '/package.json');
  s.cp(pluginSource + '/plugin.xml', pluginPath + '/plugin.xml');
  s.mkdir(pluginPath + '/www');
  s.mkdir(pluginPath + '/src');
  s.mkdir(pluginPath + '/src/android');
  s.cp(pluginSource + '/www/Empty.js', pluginPath +'/www/Empty.js');
  s.cp(
    pluginSource + '/src/android/Empty.java',
    pluginPath + '/src/android/Empty.java'
  );

  // Add the local cordova plugin
  run = s.run("add", `cordova:com.cordova.empty@${pluginUrl}`);
  await run.match("Added Cordova plugin com.cordova.empty");
  await run.expectExit(0);

  await checkUserPlugins(s, ["com.cordova.empty"]);

  // Preserve compatibility with absolute file:// paths that predate URL
  // encoding and contain URL-reserved characters.
  s.write(
    files.pathJoin('.meteor', 'cordova-plugins'),
    `com.cordova.empty@${legacyPluginUrl}\n`
  );

  // Run meteor and check if the cordova android build have the plugin file.
  run = await startAppOnAndroidEmulator(s);
  await run.stop();

  selftest.expectTrue(
    s.read(
      androidPluginSource + "/com/cordova/empty/Empty.java"
    ).indexOf('change') === -1
  );
  selftest.expectTrue(
    s.read(
      androidPluginSource + "/com/cordova/empty/Empty.java"
    ).indexOf('CordovaPlugin') > -1
  );

  // Copy changed file to the plugin
  s.cp(
    pluginSource + '/src/android/Empty_changed.java',
    pluginPath + '/src/android/Empty.java'
  );

  // Check if the local plugin will be refreshed
  run = await startAppOnAndroidEmulator(s);
  await run.stop();

  selftest.expectTrue(
    s.read(
      androidPluginSource + "/com/cordova/empty/Empty.java"
    ).indexOf('change') > -1
  );

  // Now test the same scenario but with builds
  s.cp(
    pluginSource + '/src/android/Empty.java',
    pluginPath + '/src/android/Empty.java'
  );

  run = s.run("build", '../a', "--server", "localhost:3000");
  run.waitSecs(60);
  await run.expectExit(0);

  selftest.expectTrue(
    s.read(
      '../a/android/project/app/src/main/java/com/cordova/empty/Empty.java'
    ).indexOf('change') === -1
  );

  await checkCordovaPluginExists(s, "com.cordova.empty");

  s.cp(
    pluginSource + '/src/android/Empty_changed.java',
    pluginPath + '/src/android/Empty.java'
  );

  run = s.run("build", '../a', "--server", "localhost:3000");
  run.waitSecs(60);
  await run.expectExit(0);

  selftest.expectTrue(
    s.read(
      '../a/android/project/app/src/main/java/com/cordova/empty/Empty.java'
    ).indexOf('change') > -1
  );
});

selftest.define("cordova builds with several local plugins", ["cordova"], async function () {
  var s = new Sandbox();
  await s.init();

  var run;

  await s.createApp("myapp", "package-tests");
  s.cd("myapp");

  run = s.run("add-platform", "android");
  run.waitSecs(90);
  await run.match("added platform");
  await run.expectExit(0);

  const pluginIds = ['one', 'two', 'three'].map(name => `cordova-plugin-local-${name}`);
  for (const id of pluginIds) {
    const pluginPath = `../local-plugins/${id}`;
    files.mkdir_p(files.pathJoin(s.cwd, pluginPath, 'www'));
    s.write(`${pluginPath}/package.json`,
      JSON.stringify({ name: id, version: '1.0.0', cordova: { id } }));
    s.write(`${pluginPath}/plugin.xml`, `<?xml version="1.0" encoding="UTF-8"?>
<plugin xmlns="http://apache.org/cordova/ns/plugins/1.0" id="${id}" version="1.0.0">
  <name>${id}</name>
  <js-module src="www/index.js" name="index" />
</plugin>
`);
    s.write(`${pluginPath}/www/index.js`, 'module.exports = {};\n');

    run = s.run("add", `cordova:${id}@file://${pluginPath}`);
    await run.expectExit(0);
  }

  // Apps often mix local plugins with published ones.
  run = s.run("add", "cordova:cordova-plugin-device@3.0.0");
  await run.expectExit(0);

  const pluginModules = Object.fromEntries(pluginIds.map(id => [id, 'www/index.js']));
  pluginModules['cordova-plugin-device'] = 'www/device.js';

  const buildWithPlugins = async (outputDir) => {
    run = s.run("build", outputDir, "--server", "localhost:3000");
    run.waitSecs(90);
    await run.expectExit(0);

    for (const [id, module] of Object.entries(pluginModules)) {
      await checkCordovaPluginExists(s, id);
      selftest.expectTrue(files.exists(files.pathJoin(s.cwd, outputDir,
        `android/project/app/src/main/assets/www/plugins/${id}/${module}`)));
    }
  };

  // Build a fresh Cordova project, then rebuild it to reinstall the plugins.
  await files.rm_recursive(
    files.pathJoin(s.cwd, '.meteor', 'local', 'cordova-build'));
  await buildWithPlugins('../a');

  // Earlier builds wrote local plugin paths as dependency names into this file.
  const packageJsonPath = '.meteor/local/cordova-build/package.json';
  const packageJson = JSON.parse(s.read(packageJsonPath));
  for (const id of pluginIds) {
    packageJson.dependencies[`../../../../local-plugins/${id}`] = '1.0.0';
  }
  s.write(packageJsonPath, JSON.stringify(packageJson, null, 2));
  await buildWithPlugins('../b');
});

selftest.define("meteor exits when cordova plugins change", ["slow", "cordova"], async function () {
  var s = new Sandbox();
  await s.init();

  var run;

  await s.createApp("myapp", "package-tests");
  s.cd("myapp");

  await addPlatform(s, "android");

  run = await startAppOnAndroidEmulator(s);

  // First add a plugin directly.
  var pluginRun = s.run("add", "cordova:cordova-plugin-camera@1.0.0");
  await pluginRun.expectExit(0);

  run.waitSecs(60);
  await run.matchErr("Your app's Cordova plugins have changed");
  await run.matchErr("Restart meteor");
  await run.expectExit(254);

  run = await startAppOnAndroidEmulator(s);

  // This shouldn't cause an exit because it contains the same plugin
  // that we're already using.
  pluginRun = s.run("add", "contains-old-cordova-plugin");
  await pluginRun.expectExit(0);
  run.waitSecs(60);
  await run.match("restarted");

  pluginRun = s.run("remove", "contains-old-cordova-plugin");
  await pluginRun.expectExit(0);
  run.waitSecs(60);
  await run.match("restarted");

  // This exits because it contains a new plugin, facebookconnect.
  pluginRun = s.run("add", "contains-cordova-plugin");
  await pluginRun.expectExit(0);
  run.waitSecs(60);
  await run.matchErr("Your app's Cordova plugins have changed");
  await run.matchErr("Restart meteor");
  await run.expectExit(254);

  run = await startAppOnAndroidEmulator(s);

  pluginRun = s.run("remove", "contains-cordova-plugin");
  await pluginRun.expectExit(0);
  run.waitSecs(60);
  await run.matchErr("Your app's Cordova plugins have changed");
  await run.matchErr("Restart meteor");
  await run.expectExit(254);

  run = await startAppOnAndroidEmulator(s);

  pluginRun = s.run("remove", "cordova:cordova-plugin-camera");
  await pluginRun.expectExit(0);
  run.waitSecs(60);
  await run.matchErr("Your app's Cordova plugins have changed");
  await run.matchErr("Restart meteor");
  await run.expectExit(254);

  // Adding and removing just a Meteor package that contains plugins
  // should also cause the tool to exit.
  run = await startAppOnAndroidEmulator(s);

  pluginRun = s.run("add", "contains-cordova-plugin");
  await pluginRun.expectExit(0);
  run.waitSecs(60);
  await run.matchErr("Your app's Cordova plugins have changed");
  await run.matchErr("Restart meteor");
  await run.expectExit(254);

  run = await startAppOnAndroidEmulator(s);

  pluginRun = s.run("remove", "contains-cordova-plugin");
  await pluginRun.expectExit(0);
  run.waitSecs(60);
  await run.matchErr("Your app's Cordova plugins have changed");
  await run.matchErr("Restart meteor");
  await run.expectExit(254);

  // Adding a package with a newer version of a plugin that we're
  // already using should also cause us to restart.
  pluginRun = s.run("add", "contains-old-cordova-plugin");
  await pluginRun.expectExit(0);

  run = await startAppOnAndroidEmulator(s);

  pluginRun = s.run("add", "contains-camera-cordova-plugin");
  await pluginRun.expectExit(0);

  await run.matchErr("Your app's Cordova plugins have changed");
  await run.matchErr("Restart meteor");
  await run.expectExit(254);
});

var buildAndCheckPluginInStar = selftest.markStack(async function (s, name, version) {
  var run = s.run(
    "build", '../a', "--server", "localhost:3000", "--directory");
  run.waitSecs(60);
  await run.expectExit(0);

  var starJson = JSON.parse(s.read('../a/bundle/star.json'));
  var program = _.findWhere(starJson.programs, { name: "web.cordova" });
  if (! program) {
    selftest.fail("No cordova program in star.json?");
    return;
  }
  var plugins = program.cordovaDependencies;
  await selftest.expectEqual(plugins[name], version);
});

selftest.define("cordova plugins in star.json, direct and transitive", ["slow", "cordova"], async function () {
  var s = new Sandbox();
  await s.init();

  var run;

  // Starting a run
  await s.createApp("myapp", "package-tests");
  s.cd("myapp");
  s.set("METEOR_OFFLINE_CATALOG", "t");

  run = await addPlatform(s, 'android');

  // Add a direct dependency: it should appear in star.json after we
  // build.
  run = s.run("add", "cordova:cordova-plugin-camera@1.0.0");
  await run.expectExit(0);

  await buildAndCheckPluginInStar(s, "cordova-plugin-camera", "1.0.0");

  // Add a Cordova dependency from a package, at a newer version: the
  // plugin should appear in star.json at the version added in the
  // direct dependency, even though it's older than the version that the
  // package uses.
  run = s.run("add", "contains-camera-cordova-plugin");
  await run.expectExit(0);

  await buildAndCheckPluginInStar(s, "cordova-plugin-camera", "1.0.0");

  // After removing the direct dependency, star.json should contain
  // camera@1.2.0, the version used by the package.
  run = s.run("remove", "cordova:cordova-plugin-camera");
  await run.expectExit(0);

  await buildAndCheckPluginInStar(s, "cordova-plugin-camera", "1.2.0");

  // If we add another package that uses an older version of the plugin,
  // the version in star.json shouldn't change.
  run = s.run("add", "contains-old-cordova-plugin");
  await run.expectExit(0);

  await buildAndCheckPluginInStar(s, "cordova-plugin-camera", "1.2.0");

  // If we remove the package that uses a newer version, the version in
  // star.json should change.
  run = s.run("remove", "contains-camera-cordova-plugin");
  await run.expectExit(0);

  await buildAndCheckPluginInStar(s, "cordova-plugin-camera", "1.0.0");
});

selftest.define(
  'parse cordova plugin ID and version',
  ['cordova'],
  async function () {
    const parseCordovaIdVersion =
      require('../cordova/package-id-version-parser.js').parse;

    let fullPackageId = 'some-cordova-plugin';
    await selftest.expectEqual(
      parseCordovaIdVersion(fullPackageId),
      { id: 'some-cordova-plugin', version: null }
    );

    fullPackageId = 'some-cordova-plugin@1.0.0';
    await selftest.expectEqual(
      parseCordovaIdVersion(fullPackageId),
      { id: 'some-cordova-plugin', version: '1.0.0' }
    );

    fullPackageId = '@somescope/some-cordova-plugin';
    await selftest.expectEqual(
      parseCordovaIdVersion(fullPackageId),
      { id: '@somescope/some-cordova-plugin', version: null }
    );

    fullPackageId = '@somescope/some-cordova-plugin@1.0.0';
    await selftest.expectEqual(
      parseCordovaIdVersion(fullPackageId),
      { id: '@somescope/some-cordova-plugin', version: '1.0.0' }
    );
  }
);

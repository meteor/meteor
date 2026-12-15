Package.describe({
  name: "dynamic-import",
  version: '0.8.2',
  summary: "Runtime support for Meteor 1.5 dynamic import(...) syntax",
  documentation: "README.md"
});

Package.onUse(function (api) {
  // Do not allow this package to be used in pre-Meteor 1.5 apps.
  api.use("isobuild:dynamic-import@1.5.0");

  api.use("modules");
  api.use("promise");
  api.use("fetch");
  api.use("modern-browsers");
  api.use("inter-process-messaging", "server");
  api.use("hot-module-replacement", { weak: true });

  api.mainModule("client.js", "client");
  api.mainModule("server.js", "server");
});

Package.onTest(function (api) {
  api.use(["tinytest", "modules", "dynamic-import"], "server");
  // The test boots the middleware with separate server and browser module roots.
  api.addAssets(["server.js", "common.js", "request-limits.js"], "server");
  api.mainModule("tests/access-key-routing-tests.js", "server");
});

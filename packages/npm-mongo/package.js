// This has been moved out of the `mongo` package so it can be used by the tool
// via isopacket, without having to also load ddp-server.

Package.describe({
  summary: "Wrapper around the mongo npm package",
  version: "7.0.0-beta365.0",
  documentation: null,
});

Npm.depends({
  mongodb: "7.10.0"
});

Package.onUse(function (api) {
  // An unversioned weak dependency would pin the local 7.x package at publish time.
  api.use("npm-mongo-legacy@6.9.0 || 7.0.0", "server", { weak: true });
  api.addFiles("wrapper.js", "server");
  api.export(["NpmModuleMongodb", "NpmModuleMongodbVersion"], "server");
  api.export("NpmMongoTest", "server", { testOnly: true });
  api.addAssets("index.d.ts", "server");
  api.addAssets("package-types.json", "server");
});

Package.onTest(function (api) {
  api.use(["npm-mongo", "tinytest"], "server");
  api.addAssets("wrapper.js", "server");
  api.addFiles("wrapper-tests.js", "server");
});

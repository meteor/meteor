// Publish this separately so a Meteor release does not pin the legacy major.
Package.describe({
  summary: "Optional MongoDB Node.js 6 driver for standard connection strings",
  version: "7.0.0",
  documentation: null,
});

Npm.depends({
  mongodb: "6.22.0",
});

Package.onUse(function (api) {
  api.addFiles("wrapper.js", "server");
  api.export(["NpmModuleMongodb", "NpmModuleMongodbVersion"], "server");
  api.addAssets("index.d.ts", "server");
});

Package.onTest(function (api) {
  api.use("tinytest", "server");
  // Test the wrapper without selecting the legacy driver for other package tests.
  api.addFiles(["wrapper.js", "wrapper-tests.js"], "server");
});

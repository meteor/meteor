Package.describe({
  name: "modules",
  version: '0.20.3',
  summary: "CommonJS module system",
  documentation: "README.md"
});

Npm.depends({
  "@meteorjs/reify": "0.26.0-beta.0",
  "meteor-babel-helpers": "0.0.3",
});

// This package only enables the JavaScript runtime. The server loader
// installs its own compiler for the deployment platform.
Npm.strip({
  "@meteorjs": ["/reify-native-"],
});

Package.onUse(function(api) {
  api.use("modules-runtime");
  api.use("modules-runtime-hot", { weak: true });
  api.mainModule("client.js", "client");
  api.mainModule("server.js", "server");
  api.export("meteorInstall");

  // When compiling legacy code, the babel-compiler and meteor-babel
  // packages assume meteorBabelHelpers.sanitizeForInObject is defined.
  // Since the modules package is responsible for code from node_modules,
  // it must also be responsible for exposing this runtime helper, but
  // only in the legacy bundle.
  api.addFiles("legacy.js", "legacy");
  api.export("meteorBabelHelpers", "legacy");
});

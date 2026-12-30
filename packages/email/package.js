Package.describe({
  summary: "Send email messages",
  version: "4.0.0-beta365.0",
});

Npm.depends({
  nodemailer: '10.6.4',
  'stream-buffers': '3.0.3',
});

Package.onUse(function (api) {
  api.use(["ecmascript", "logging", "callback-hook"], "server");
  api.addAssets("email.d.ts", "server");
  api.types("email.native.d.ts");
  api.mainModule("email.js", "server");
  api.export(["Email", "EmailInternals"], "server");
  api.export("EmailTest", "server", { testOnly: true });
});

Package.onTest(function (api) {
  api.use("email", "server");
  api.use(["tinytest", "ecmascript"]);
  api.addFiles("email_tests.js", "server");
});

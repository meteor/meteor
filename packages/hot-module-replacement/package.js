Package.describe({
  name: 'hot-module-replacement',
  version: '0.6.2',
  summary: 'Update code in development without reloading the page',
  documentation: 'README.md',
  debugOnly: true,
});

Package.onUse(function(api) {
  api.use('modules');
  api.use('meteor');
  api.use('hot-code-push', { unordered: true });

  api.addAssets('hot-module-replacement.d.ts', 'server');
  api.types('hot-module-replacement.native.d.ts');

  // Provides polyfills needed by Meteor.absoluteUrl in legacy browsers
  api.use('ecmascript-runtime-client', { weak: true });

  api.imply('modules-runtime-hot@0.14.2');
  api.addFiles(['./hot-api.js', './accepts-update.js', './client.js'], 'client');
  api.addFiles('./server.js', 'server');
});

Package.onTest(function(api) {
  api.use(['ecmascript', 'tinytest']);
  api.addFiles('./accepts-update-tests.js', 'client');
});

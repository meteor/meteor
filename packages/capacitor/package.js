Package.describe({
  summary: "Run Meteor clients on mobile and desktop with Capacitor",
  version: '0.1.0-alpha.0',
});

Package.registerToolExtension({
  id: 'meteor:capacitor',
  label: 'Meteor Capacitor',
  appRootFiles: ['meteor.electron'],
  nativeProjectConfig: {
    file: 'capacitor.config',
    platformEnv: 'METEOR_CAPACITOR_PLATFORM',
    paths: { android: ['android', 'path'], ios: ['ios', 'path'] },
  },
  apiVersion: '1.0',
  platforms: [
    {
      name: 'android',
      kind: 'mobile',
      provider: 'capacitor',
      claimsBuiltIn: true,
      aliases: ['capacitor:android'],
      buildTargets: ['web.capacitor'],
      nativeProjectDir: 'android',
      hcpMode: 'native-runtime',
    },
    {
      name: 'ios',
      kind: 'mobile',
      provider: 'capacitor',
      claimsBuiltIn: true,
      aliases: ['capacitor:ios'],
      buildTargets: ['web.capacitor'],
      nativeProjectDir: 'ios',
      hcpMode: 'native-runtime',
    },
    {
      name: 'electron',
      kind: 'desktop',
      provider: 'capacitor',
      aliases: ['capacitor:electron'],
      buildTargets: ['web.capacitor'],
      nativeProjectDir: 'electron',
      nativeProjectMarker: 'capacitor.electron.config.ts',
      hcpMode: 'native-runtime',
    },
  ],
  buildTargets: [
    {
      name: 'web.capacitor',
      baseArch: 'web.cordova',
      outputKind: 'web-dir',
      runtime: 'native-webview',
      hcpMode: 'native-runtime',
    },
  ],
  capabilities: {
    run: true,
    build: true,
    addPlatform: true,
    removePlatform: true,
    nativeSync: true,
    nativeOpen: true,
    targetSelection: true,
    hcp: true,
  },
});

Package.registerBuildPlugin({
  name: 'capacitor',
  sources: [
    'lib/constants.js',
    'lib/web-program.js',
    'lib/config.js',
    'lib/hcp.js',
    'lib/dependencies.js',
    'lib/build-context.js',
    'lib/android-bundle.js',
    'lib/build.js',
    'lib/electron.js',
    'lib/electron-compatibility.js',
    'lib/transforms.js',
    'lib/readiness.js',
    'lib/processes.js',
    'lib/command.js',
    'capacitor_plugin.js',
  ],
  use: ['modules@0.8.2', 'ecmascript', 'tools-core', 'boilerplate-generator'],
});

Package.onUse(function (api) {
  api.use('ecmascript', ['client', 'server']);
  api.use('isobuild:compiler-plugin@1.0.0');
  api.use(['tools-core', 'webapp']);

  api.mainModule('capacitor_client.js', 'client');
  api.mainModule('capacitor_server.js', 'server');
  api.types('capacitor.d.ts');
});

Package.onTest(function (api) {
  api.use(['tinytest', 'ecmascript', 'capacitor', 'tools-core']);
  api.use('webapp-hashing', 'server');
  api.addFiles(['capacitor_client_tests.js'], 'client');
  api.addFiles(['capacitor_tests.js'], 'server');
});

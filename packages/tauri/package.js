Package.describe({
  summary: 'Run and package Meteor desktop and mobile applications with Tauri',
  version: '0.1.0-alpha.0',
});

Package.registerToolExtension({
  id: 'meteor:tauri', label: 'Tauri', apiVersion: '1.0',
  platforms: ['macos', 'windows', 'linux', 'android', 'ios'].map(os => ({
    name: 'tauri-' + os, kind: ['android', 'ios'].includes(os) ? 'mobile' : 'desktop', provider: 'tauri',
    buildTargets: ['web.tauri'], nativeProjectDir: 'src-tauri', hcpMode: 'native-runtime',
  })),
  buildTargets: [{
    name: 'web.tauri', baseArch: 'web.cordova', outputKind: 'web-dir',
    runtime: 'native-webview', hcpMode: 'native-runtime',
  }],
  capabilities: { run: true, build: true, addPlatform: true, removePlatform: true, hcp: true },
});

Package.registerBuildPlugin({
  name: 'tauri', sources: ['plugin.js'],
  use: ['ecmascript', 'modules', 'tools-core', 'boilerplate-generator', 'webapp-hashing'],
});

Package.onUse(api => {
  api.use(['ecmascript', 'autoupdate', 'reload']);
  api.use(['boilerplate-generator', 'webapp-hashing', 'webapp'], 'server');
  api.mainModule('client.js', 'client');
  api.mainModule('server.js', 'server');
  api.types('tauri.d.ts');
});

const path = require('path');
const { createHash } = require('crypto');

// This asset participates in the ordinary web.cordova manifest and version.
// The server needs no Electron installation or separate update endpoint.
Plugin.registerCompiler({ filenames: ['meteor.electron'], archMatching: 'web.cordova' }, () => ({
  processFilesForTarget(files) {
    for (const file of files) {
      if (file.getPackageName() || file.getPathInPackage() !== 'meteor.electron') continue;
      const root = file.getSourceRoot();
      const hash = createHash('sha256');
      const add = (name, value) => hash.update(JSON.stringify([name, String(value).replace(/\r\n/g, '\n')]));
      add('runtime', file.getContentsAsString().trim());
      for (const name of ['main.ts', 'capacitor.electron.config.ts', 'electron-builder.config.js',
        'package.json', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'meteor-native-dependencies.json']) {
        add(name, file.readAndWatchFile(path.join(root, 'electron', name)) || '');
      }
      const shrinkwrap = file.readAndWatchFile(path.join(root, 'electron', 'npm-shrinkwrap.json'));
      if (shrinkwrap) add('npm-shrinkwrap.json', shrinkwrap);
      const config = Plugin.projectConfig.findProjectConfig(root, 'capacitor.config');
      if (config) add(path.basename(config), file.readAndWatchFile(config));
      file.addAsset({ path: 'meteor-electron-compatibility.json', data: Buffer.from(JSON.stringify({
        platform: 'electron', fingerprint: hash.digest('hex'),
      })) });
    }
  },
}));

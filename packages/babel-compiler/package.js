Package.describe({
  name: "babel-compiler",
  summary: "Parser/transpiler for ECMAScript 2015+ syntax",
  version: '7.14.2-beta347.0',
  devOnly: true,
});

Npm.depends({
  '@meteorjs/babel': '7.20.3-beta.0',
  'json5': '2.2.3',
  'semver': '7.6.3',
  "@meteorjs/swc-core": "1.15.3",
});

Package.onUse(function (api) {
  api.use('ecmascript-runtime', 'server');
  api.use('modern-browsers');

  api.addFiles([
    'babel.js',
    'babel-compiler.js',
    'versions.js',
  ], 'server');

  api.export('Babel', 'server');
  api.export('BabelCompiler', 'server');
  api.export('SwcCompiler', 'server');
});

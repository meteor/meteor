Package.describe({
  name: "babel-compiler",
  summary: "Parser/transpiler for ECMAScript 2015+ syntax",
  version: '7.15.2',
  devOnly: true,
});

Npm.depends({
  '@meteorjs/babel': '7.20.2',
  // The post-SWC step imports the compiler directly. The published Babel
  // wrapper still has its own JS dependency until the paired release.
  '@meteorjs/reify': '0.26.0-beta.0',
  'json5': '2.2.3',
  "@meteorjs/swc-core": "1.16.2",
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

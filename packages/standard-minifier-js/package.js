Package.describe({
  name: 'standard-minifier-js',
  version: '3.3.1',
  summary: 'Standard javascript minifiers used with Meteor apps by default.',
  documentation: 'README.md',
  devOnly: true,
});

Package.registerBuildPlugin({
  name: "minifyStdJS",
  use: [
    'minifier-js',
    'ecmascript'
  ],
  npmDependencies: {
    '@meteorjs/swc-core': '1.16.2',
    'acorn': '8.10.0',
    "@babel/runtime": "7.29.10",
    '@babel/parser': '7.22.7',
    'terser': '5.51.4',
    '@meteorjs/reify': '0.25.4',
    '@jridgewell/sourcemap-codec': '1.6.0',
  },
  sources: [
    'plugin/minify-js.js',
    'plugin/stats.js',
    'plugin/source-map-concatenator.js',
  ],
});

Package.onUse(function(api) {
  // An older tool would serve a map meant to be hidden.
  api.use('isobuild:minifier-plugin@1.1.0');
});

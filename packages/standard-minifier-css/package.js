Package.describe({
  name: 'standard-minifier-css',
  version: '1.11.0-beta365.0',
  summary: 'Standard css minifier used with Meteor apps by default.',
  documentation: 'README.md',
  devOnly: true,
});

Package.registerBuildPlugin({
  name: "minifyStdCSS",
  use: [
    'minifier-css',
    'ecmascript',
    'logging',
  ],
  npmDependencies: {
    "@babel/runtime": "7.29.10",
    "source-map": "0.7.4",
    "lru-cache": "6.0.0",
    "micromatch": "4.0.8",
  },
  sources: [
    'plugin/minify-css.js',
  ]
});

Package.onUse(function(api) {
  api.use('minifier-css');
  api.use('isobuild:minifier-plugin@1.0.0');
  api.use('logging');
});

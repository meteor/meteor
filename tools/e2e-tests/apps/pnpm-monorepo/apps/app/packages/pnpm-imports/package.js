Package.describe({ name: 'pnpm-imports', version: '1.0.0' });

Package.onUse(api => {
  api.use('ecmascript');
  api.mainModule('client.js', 'client');
});

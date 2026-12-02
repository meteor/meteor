const previousPackage = global.Package;
afterEach(() => {
  if (previousPackage === undefined) delete global.Package;
  else global.Package = previousPackage;
});

test.each([
  ['desktop', [{ name: 'tauri-macos', provider: 'tauri' }], 'tauri-macos', null, false],
  ['mobile', [{ name: 'ios', provider: 'capacitor' }], null, 'ios', true],
  ['browser', [], null, null, false],
])('%s run routes only to its selected provider with both packages installed', (_, targets, desktop, mobile, capacitor) => {
  global.Package = { meteor: { Meteor: {}, global: {
    packageVersionMap: { capacitor: '1', tauri: '1' },
    currentCommand: { name: 'run', options: { args: targets.map(p => p.name) }, nativeTargets: targets },
  } } };
  const { createMeteorToolContext } = require('../../../packages/tools-core/lib/lifecycle');
  const { isMeteorAppCapacitor } = require('../../../packages/tools-core/lib/meteor');
  expect(createMeteorToolContext({ provider: 'tauri' }).platform).toBe(desktop);
  expect(createMeteorToolContext({ provider: 'capacitor' }).platform).toBe(mobile);
  expect(createMeteorToolContext().isNative).toBe(targets.length > 0);
  expect(isMeteorAppCapacitor()).toBe(capacitor);
});

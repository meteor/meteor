const previousPackage = global.Package;
afterEach(() => {
  if (previousPackage === undefined) delete global.Package;
  else global.Package = previousPackage;
});

test.each([
  ['desktop', [{ name: 'tauri-macos', provider: 'tauri' }], 'tauri-macos', null, false],
  ['Capacitor mobile', [{ name: 'ios', provider: 'capacitor' }], null, 'ios', true],
  ['Tauri mobile', [{ name: 'tauri-android', provider: 'tauri' }], 'tauri-android', null, false],
  ['both', [{ name: 'ios', provider: 'capacitor' }, { name: 'tauri-android', provider: 'tauri' }],
    'tauri-android', 'ios', true],
  ['browser', [], null, null, false],
])('%s run routes to the selected providers with both packages installed', (_, targets, tauri, mobile, capacitor) => {
  global.Package = { meteor: { Meteor: {}, global: {
    packageVersionMap: { capacitor: '1', tauri: '1' },
    currentCommand: { name: 'run', options: { args: targets.map(p => p.name) }, nativeTargets: targets },
  } } };
  const { createMeteorToolContext } = require('../../../packages/tools-core/lib/lifecycle');
  const { isMeteorAppCapacitor, getMeteorAppNativeMode } = require('../../../packages/tools-core/lib/meteor');
  expect(createMeteorToolContext({ provider: 'tauri' }).platform).toBe(tauri);
  expect(createMeteorToolContext({ provider: 'capacitor' }).platform).toBe(mobile);
  expect(createMeteorToolContext().isNative).toBe(targets.length > 0);
  expect(isMeteorAppCapacitor()).toBe(capacitor);
  if (targets.length) {
    expect(getMeteorAppNativeMode({ METEOR_CAPACITOR_MODE: 'livereload' })).toBe(capacitor ? 'livereload' : 'bundled');
  }
});

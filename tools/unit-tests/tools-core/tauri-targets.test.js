const { selectTargets, resolveServerUrl } = require('../../../packages/tauri/targets');

const select = (command, options, targets = [], host = 'tauri-macos') => selectTargets({
  command, options, host, platforms: ['browser', 'server', ...targets],
  nativeTargets: targets.map(name => ({ name, provider: name.startsWith('tauri-') ? 'tauri' : 'capacitor' })),
});

test.each(['android', 'ios'])('Tauri %s coexists with the plain Capacitor target', os => {
  const name = `tauri-${os}`;
  expect(select('run', {}, [os, name])).toEqual([name]);
  expect(select('run', {}, [name, os])).toEqual([name]);
  expect(select('run', {}, [os])).toEqual([]);
  expect(select('add-platform', { args: [os, name] })).toEqual([name]);
  expect(select('build', { platforms: `${os},${name}` })).toEqual([name]);
  expect(select('build', { 'server-only': true }, [name, 'tauri-macos'])).toEqual([]);
});

test('native OS checks apply only to selected targets', () => {
  expect(select('build', { platforms: 'tauri-android' }, ['tauri-ios'], 'tauri-linux')).toEqual(['tauri-android']);
  expect(() => select('run', {}, ['tauri-ios'], 'tauri-linux')).toThrow(/Xcode/);
  expect(() => select('build', {}, ['tauri-ios', 'tauri-macos'])).toThrow(/--platforms/);
  expect(select('build', {}, ['tauri-linux', 'tauri-macos'])).toEqual(['tauri-macos']);
});

test.each([['tauri-linux', 'tauri-macos'], ['tauri-macos', 'tauri-linux'], ['tauri-android', 'tauri-ios']])(
  'ambiguous runs fail regardless of target order: %s %s', (a, b) => {
    expect(() => select('run', {}, [a, b])).toThrow(/one Tauri target/);
  });

test('mobile development uses the host reachable from each emulator unless explicitly configured', () => {
  const run = { command: 'run', port: '3419', env: {}, options: {} };
  expect(resolveServerUrl({ ...run, platform: 'tauri-ios' })).toBe('http://127.0.0.1:3419/');
  expect(resolveServerUrl({ ...run, platform: 'tauri-android' })).toBe('http://10.0.2.2:3419/');
  expect(resolveServerUrl({ ...run, platform: 'tauri-android',
    env: { MOBILE_ROOT_URL: 'https://other.example.com' },
    options: { 'mobile-server': 'https://dev.example.com/app/' },
  })).toBe('https://dev.example.com/app/');
});

test('only an Android debug build accepts the cleartext emulator gateway', () => {
  const server = 'http://10.0.2.2:3419';
  const build = { command: 'build', platform: 'tauri-android', env: {}, options: { server, debug: true } };
  expect(resolveServerUrl(build)).toBe(`${server}/`);
  expect(() => resolveServerUrl({ ...build, options: { server } })).toThrow(/HTTPS/);
  expect(() => resolveServerUrl({ ...build, platform: 'tauri-ios' })).toThrow(/HTTPS/);
  expect(() => resolveServerUrl({ ...build, options: {} })).toThrow(/--server/);
});

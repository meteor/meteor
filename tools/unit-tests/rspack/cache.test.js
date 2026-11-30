const { applyPersistentCacheDefault } = require('../../../npm-packages/meteor-rspack/lib/cache');

describe('Rspack persistent cache default', () => {
  const persistent = { type: 'persistent' };

  test.each([
    ['2.2.7', persistent, undefined],
    ['2.3.0', persistent, true],
    ['2.3.4', { ...persistent, maxAge: 60 }, false],
    ['2.3.4', { ...persistent, portable: true }, false],
    ['2.3.4', { ...persistent, portable: false }, true],
    ['2.3.4', false, undefined],
    ['2.3.4', true, undefined],
    ['2.3.4', { type: 'memory' }, undefined],
    ['2.3.4', undefined, undefined],
  ])('with core %s and cache %j, newCache is %s', (version, cache, expected) => {
    const config = { cache, experiments: { nativeWatcher: true } };
    applyPersistentCacheDefault(config, version);
    expect(config.experiments.newCache).toBe(expected);
    expect(config.experiments.nativeWatcher).toBe(true);
  });

  test.each([
    [false, persistent],
    [true, { ...persistent, maxAge: 60 }],
    [{ loader: false }, persistent],
  ])('honors an explicit newCache of %j', (newCache, cache) => {
    const config = { cache, experiments: { newCache } };
    applyPersistentCacheDefault(config, '2.3.4');
    expect(config.experiments.newCache).toBe(newCache);
  });
});

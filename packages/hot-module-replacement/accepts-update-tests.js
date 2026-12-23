import { checkModuleAcceptsUpdate } from './accepts-update.js';

// Checks an update to module E. `importers` maps each module to the modules
// that import it, and `hot` has the modules that accept or decline updates.
function check(importers, hot) {
  const checked = new Set();
  const importedBy = {};
  Object.keys(importers).forEach(id => {
    importedBy[id] = new Set(importers[id]);
  });
  const accepts = checkModuleAcceptsUpdate(
    'E', checked, importedBy, id => (id in hot ? hot[id] : null)
  );
  return accepts && Array.from(checked).sort().join('');
}

// B imports C and D, which both import E
const diamond = { E: ['C', 'D'], C: ['B'], D: ['B'], B: ['A'], A: ['/'] };

Tinytest.add('hot-module-replacement - common ancestor', test => {
  test.equal(check(diamond, { A: true }), 'ABCDE');
  test.equal(check(diamond, { B: true }), 'BCDE');
  test.isFalse(check(diamond, { A: false }));
  test.isFalse(check(diamond, {}));
});

Tinytest.add('hot-module-replacement - every importer must accept', test => {
  [['A', 'C', 'D'], ['D', 'C', 'A']].forEach(E => {
    test.equal(check({ ...diamond, E }, { A: true }), 'ABCDE');
    test.isFalse(check({ ...diamond, E }, { A: true, D: false }));
    test.isFalse(check({ ...diamond, E, D: ['/'] }, { A: true }));
    test.isFalse(check({ ...diamond, E, D: [] }, { A: true }));
  });
});

Tinytest.add('hot-module-replacement - circular dependencies', test => {
  const circular = { E: ['C'], C: ['D', 'A'], D: ['C'], A: ['/'] };
  test.equal(check(circular, { A: true }), 'ACDE');
  test.isFalse(check(circular, {}));
  test.isFalse(check({ E: ['C'], C: ['E'] }, {}));

  // A accepts the update for E, but nothing accepts it for C and D
  const isolated = { E: ['A', 'C'], C: ['D', '/'], D: ['C'] };
  test.isFalse(check(isolated, { A: true }));
});

Tinytest.add('hot-module-replacement - eagerly required modules', test => {
  test.equal(check({ E: ['/', 'A'] }, { A: true }), 'AE');
  test.isFalse(check({ E: ['/', 'A'] }, { A: false }));
  test.isFalse(check({ E: ['/'] }, {}));
});

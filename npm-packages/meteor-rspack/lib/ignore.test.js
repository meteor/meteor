const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  createIgnoreGlobConfig,
  createIgnoreMatcherSource,
  createIgnoreRegex,
  getMeteorIgnoreEntries,
  isExcludedAppDirectory,
  requestDirectory,
  resourcePath,
} = require('./ignore.js');

describe.each([
  ['client', 'server'],
  ['server', 'client'],
])('%s bundles', (target, excluded) => {
  const root = path.resolve('workspace', excluded, 'app');
  const isExcluded = file =>
    isExcludedAppDirectory(root, path.dirname(path.resolve(root, file)), target);

  test(`exclude ${excluded}/ directories at the root and in nested app code`, () => {
    expect(isExcluded(`${excluded}/main.js`)).toBe(true);
    expect(isExcluded(`imports/api/${excluded}/data.json`)).toBe(true);
    expect(isExcluded(`imports/api/${excluded}-shared/main.js`)).toBe(false);
    expect(isExcluded(`imports/api/${excluded}.js`)).toBe(false);
    expect(isExcluded(`imports/api/${target}/main.js`)).toBe(false);
  });

  test('ignore parent directories, sibling projects and dependency internals', () => {
    expect(isExcluded('imports/api/shared.js')).toBe(false);
    expect(isExcluded(`../app-other/${excluded}/main.js`)).toBe(false);
    expect(isExcluded(`imports/node_modules/pkg/${excluded}/main.js`)).toBe(false);
    expect(isExcluded(`${excluded}/node_modules/pkg/main.js`)).toBe(true);
  });
});

test('client bundles exclude the top-level private directory', () => {
  const root = path.resolve('workspace', 'app');
  const isExcluded = (file, target) =>
    isExcludedAppDirectory(root, path.dirname(path.resolve(root, file)), target);

  expect(isExcluded('private/settings.json', 'client')).toBe(true);
  expect(isExcluded('private/node_modules/pkg/index.js', 'client')).toBe(true);
  expect(isExcluded('imports/private/settings.json', 'client')).toBe(false);
  expect(isExcluded('private/settings.json', 'server')).toBe(false);
});

describe('resolved resources', () => {
  let root;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'meteor-rspack-resource-'));
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  test('drop the query and fragment', () => {
    expect(resourcePath('/app/imports/shared.js?path=/server/index.js')).toBe(
      '/app/imports/shared.js'
    );
    expect(resourcePath('/app/imports/shared.js#/server/index.js')).toBe(
      '/app/imports/shared.js'
    );
  });

  test('keep a literal # that Rspack escapes with a zero-width space', () => {
    expect(resourcePath('/a\u200b#b/server/index.js?raw#top')).toBe('/a#b/server/index.js');
  });

  (process.platform === 'win32' ? test.skip : test)(
    'keep a literal ? in a path that exists',
    () => {
      const file = path.join(root, 'what?/server/index.js');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '');
      expect(resourcePath(`${file}?raw=1`)).toBe(file);
    }
  );
});

describe('requested directories', () => {
  let root;
  let context;
  let server;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'meteor-rspack-request-'));
    context = path.join(root, 'imports');
    server = path.join(context, 'api', 'server');
    fs.mkdirSync(server, { recursive: true });
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  test('use the path a relative or root request names, before symlinks', () => {
    expect(requestDirectory(root, context, './api/server/keys')).toBe(server);
    expect(requestDirectory(root, context, './api/server')).toBe(server);
    expect(requestDirectory(root, context, '!!raw-loader!./api/server/a.txt?raw')).toBe(server);
    expect(requestDirectory(root, context, '/imports/api/server/keys')).toBe(server);
    expect(requestDirectory(root, context, path.join(server, 'keys.js'))).toBe(server);
  });

  test('use the resolved file when an extensionless request also names a directory', () => {
    const resolve = jest.fn(() => server + '.ts');
    expect(requestDirectory(root, context, './api/server', resolve)).toBe(path.dirname(server));
    expect(resolve).toHaveBeenCalledWith(context, './api/server');
    expect(requestDirectory(root, context, '/imports/api/server', resolve)).toBe(path.dirname(server));
    expect(requestDirectory(root, context, './api/server/', resolve)).toBe(server);
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  test('keep directory requests when Rspack picks the index or cannot resolve a file', () => {
    const resolveIndex = () => path.join(server, 'index.js');
    expect(requestDirectory(root, context, './api/server', resolveIndex)).toBe(server);
    expect(requestDirectory(root, context, './api/server', () => false)).toBe(server);
  });

  test('recognize a sibling file when Rspack escapes a # in the project path', () => {
    const app = path.join(root, 'app#1');
    const directory = path.join(app, 'server');
    fs.mkdirSync(directory, { recursive: true });
    const resolve = () => directory.replace(/#/g, '\u200b#') + '.js';
    expect(requestDirectory(app, app, './server', resolve)).toBe(app);
  });

  test('leave bare and aliased requests to the resolved path', () => {
    expect(requestDirectory(root, context, 'pkg/server/index')).toBe(null);
    expect(requestDirectory(root, context, '@alias/server/keys')).toBe(null);
  });
});

// Compiles the factory emitted into the generated eager-test module and wires
// it to the same `ignore` module that module imports, so the assertions below
// exercise the exact code that runs inside the bundle.
const compileMatcher = entries => {
  const { modulePath, source } = createIgnoreMatcherSource(entries);

  // eslint-disable-next-line no-new-func -- the input is this package's own
  // generated source, not user data.
  return new Function('createIgnore', `return (${source})(createIgnore);`)(
    require(modulePath),
  );
};

const withMeteorIgnoreEnv = (value, fn) => {
  const previous = process.env.METEOR_IGNORE;
  if (value === undefined) {
    delete process.env.METEOR_IGNORE;
  } else {
    process.env.METEOR_IGNORE = value;
  }
  try {
    return fn();
  } finally {
    if (previous === undefined) {
      delete process.env.METEOR_IGNORE;
    } else {
      process.env.METEOR_IGNORE = previous;
    }
  }
};

describe('createIgnoreMatcherSource', () => {
  test('re-includes a file a later negation pattern rescues', () => {
    const isIgnored = compileMatcher([
      '*.tests.ts',
      '!/imports/localization/LanguageSections.tests.ts',
    ]);

    expect(isIgnored('./imports/localization/LanguageSections.tests.ts')).toBe(
      false,
    );
  });

  test('still ignores files no negation pattern rescues', () => {
    const isIgnored = compileMatcher([
      '*.tests.ts',
      '!/imports/localization/LanguageSections.tests.ts',
    ]);

    expect(isIgnored('./imports/localization/Other.tests.ts')).toBe(true);
  });

  test('lets the last matching pattern win when a positive follows a negation', () => {
    const isIgnored = compileMatcher([
      '*.tests.ts',
      '!/imports/a/B.tests.ts',
      '/imports/a/',
    ]);

    expect(isIgnored('./imports/a/B.tests.ts')).toBe(true);
  });

  test('ignores nothing when every pattern is a negation', () => {
    const isIgnored = compileMatcher(['!/imports/a/B.tests.ts']);

    expect(isIgnored('./imports/a/B.tests.ts')).toBe(false);
  });

  test('returns null when there are no patterns', () => {
    expect(createIgnoreMatcherSource([])).toBeNull();
  });

  test('anchors a rooted pattern to the project root', () => {
    const isIgnored = compileMatcher(['/imports/a.tests.ts']);

    expect(isIgnored('./imports/a.tests.ts')).toBe(true);
    expect(isIgnored('./packages/imports/a.tests.ts')).toBe(false);
  });

  test('supports character classes', () => {
    const isIgnored = compileMatcher(['shard-[a-c].tests.ts']);

    expect(isIgnored('./imports/shard-b.tests.ts')).toBe(true);
    expect(isIgnored('./imports/shard-d.tests.ts')).toBe(false);
  });

  test('supports the single-character wildcard', () => {
    const isIgnored = compileMatcher(['shard-?.tests.ts']);

    expect(isIgnored('./imports/shard-1.tests.ts')).toBe(true);
    expect(isIgnored('./imports/shard-12.tests.ts')).toBe(false);
  });

  test('matches a **/ pattern at the project root too', () => {
    const isIgnored = compileMatcher(['**/legacy.tests.ts']);

    expect(isIgnored('./legacy.tests.ts')).toBe(true);
    expect(isIgnored('./imports/legacy.tests.ts')).toBe(true);
  });

  test('does not let a negation rescue a file under an excluded directory', () => {
    const isIgnored = compileMatcher(['/imports/', '!/imports/a.tests.ts']);

    expect(isIgnored('./imports/a.tests.ts')).toBe(true);
  });
});

describe('createIgnoreRegex', () => {
  test('matches paths covered by a positive pattern', () => {
    const regex = createIgnoreRegex(createIgnoreGlobConfig(['node_modules/']));

    expect(regex.test('./node_modules/foo/index.js')).toBe(true);
    expect(regex.test('./imports/a.js')).toBe(false);
  });
});

describe('getMeteorIgnoreEntries', () => {
  let projectDir;

  beforeEach(() => {
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meteor-ignore-'));
  });

  afterEach(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
  });

  test('appends METEOR_IGNORE patterns after the .meteorignore ones', () => {
    fs.writeFileSync(
      path.join(projectDir, '.meteorignore'),
      '# comment\n*.tests.ts\n\n',
    );

    const entries = withMeteorIgnoreEnv(
      '!/imports/a/B.tests.ts  /imports/c',
      () => getMeteorIgnoreEntries(projectDir),
    );

    expect(entries).toEqual([
      '*.tests.ts',
      '!/imports/a/B.tests.ts',
      '/imports/c',
    ]);
  });

  test('returns METEOR_IGNORE patterns when there is no .meteorignore file', () => {
    const entries = withMeteorIgnoreEnv('*.tests.ts', () =>
      getMeteorIgnoreEntries(projectDir),
    );

    expect(entries).toEqual(['*.tests.ts']);
  });

  test('returns an empty array when neither source has patterns', () => {
    const entries = withMeteorIgnoreEnv(undefined, () =>
      getMeteorIgnoreEntries(projectDir),
    );

    expect(entries).toEqual([]);
  });
});

// The folder ignores generateEagerTestFile hands to Rspack as the context
// `exclude`. Rspack tests that regex against absolute module paths built with
// the platform separator, so on Windows they arrive with backslashes.
const EAGER_TEST_IGNORES = [
  '**/node_modules/**',
  '**/.meteor/**',
  '**/public/**',
  '**/private/**',
  '**/_build/**',
  '**/client/**',
];

function excludeFor(rootPath) {
  return createIgnoreRegex(createIgnoreGlobConfig(EAGER_TEST_IGNORES), rootPath);
}

describe('createIgnoreRegex', () => {
  describe('POSIX absolute paths', () => {
    const exclude = excludeFor('/Users/dev/app');

    test('excludes ignored folders below the project root', () => {
      expect(exclude.test('/Users/dev/app/node_modules/pkg/index.test.js')).toBe(true);
      expect(exclude.test('/Users/dev/app/client/thing.test.js')).toBe(true);
    });

    test('keeps app test files', () => {
      expect(exclude.test('/Users/dev/app/imports/api/thing.test.js')).toBe(false);
    });

    test('keeps app test files when a parent folder is named private (#14688)', () => {
      const privateExclude = excludeFor('/private/tmp/app');
      expect(privateExclude.test('/private/tmp/app/imports/thing.test.js')).toBe(false);
      expect(privateExclude.test('/private/tmp/app/private/thing.test.js')).toBe(true);
    });
  });

  describe('Windows absolute paths', () => {
    const exclude = excludeFor('C:\\Users\\dev\\app');

    test('excludes ignored folders joined with backslashes (#14513)', () => {
      expect(exclude.test('C:\\Users\\dev\\app\\node_modules\\pkg\\index.test.js')).toBe(true);
      expect(exclude.test('C:\\Users\\dev\\app\\client\\thing.test.js')).toBe(true);
    });

    test('keeps app test files', () => {
      expect(exclude.test('C:\\Users\\dev\\app\\imports\\api\\thing.test.js')).toBe(false);
    });

    test('accepts a forward-slash root joined with backslashes', () => {
      const mixedExclude = excludeFor('C:/Users/dev/app');
      expect(mixedExclude.test('C:/Users/dev/app\\node_modules\\pkg\\index.test.js')).toBe(true);
      expect(mixedExclude.test('C:/Users/dev/app\\imports\\thing.test.js')).toBe(false);
    });

    test('keeps app test files when a parent folder is named private', () => {
      const privateExclude = excludeFor('C:\\Users\\dev\\private\\app');
      expect(privateExclude.test('C:\\Users\\dev\\private\\app\\imports\\thing.test.js')).toBe(false);
    });
  });

  describe('without a root path', () => {
    test('matches relative context keys', () => {
      const exclude = createIgnoreRegex(createIgnoreGlobConfig(['tests/fixtures/**']));
      expect(exclude.test('./tests/fixtures/thing.test.js')).toBe(true);
      expect(exclude.test('./imports/thing.test.js')).toBe(false);
    });

    test('keeps a single star within one path segment', () => {
      const exclude = createIgnoreRegex(createIgnoreGlobConfig(['imports/*.test.js']));
      expect(exclude.test('./imports/thing.test.js')).toBe(true);
      expect(exclude.test('./imports/nested/thing.test.js')).toBe(false);
    });

    test('never matches when every pattern is a negation', () => {
      const exclude = createIgnoreRegex(createIgnoreGlobConfig(['!imports/**']));
      expect(exclude.test('./imports/thing.test.js')).toBe(false);
    });
  });

  test('survives being embedded as a regex literal in generated code', () => {
    const exclude = excludeFor('C:\\Users\\dev\\app');
    const embedded = new Function(`return ${exclude.toString()};`)();
    expect(embedded.test('C:\\Users\\dev\\app\\node_modules\\pkg\\index.test.js')).toBe(true);
    expect(embedded.test('C:\\Users\\dev\\app\\imports\\thing.test.js')).toBe(false);
  });
});

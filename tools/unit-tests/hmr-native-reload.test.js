const fs = require('node:fs');
const vm = require('node:vm');

const client = fs.readFileSync(require.resolve('../../packages/hot-module-replacement/client.js'), 'utf8');

test('a downloaded native update resumes its pending migration when HMR falls back', () => {
  const registerMigration = jest.fn();
  const watchVersions = jest.fn();
  const reload = jest.fn();
  const retry = jest.fn();
  const versions = { 'web.cordova': { versionNonRefreshable: 'before' } };
  vm.runInNewContext(client, {
    require: () => ({}),
    module: {},
    console: { log() {} },
    Meteor: { isCordova: true, absoluteUrl: () => 'http://localhost', startup: cb => cb() },
    WebSocket: class { addEventListener() {} },
    __meteor_runtime_config__: { autoupdate: { versions } },
    Package: {
      reload: { Reload: { _reload: reload, _onMigrate: registerMigration } },
      autoupdate: { Autoupdate: { _clientVersions: { watch: watchVersions } } },
    },
  });

  const [[onMigrate]] = registerMigration.mock.calls;
  const [[onVersion]] = watchVersions.mock.calls;
  expect(onMigrate(retry)).toEqual([false]);
  onVersion({ _id: 'web.cordova', versionNonRefreshable: 'after' });
  expect(retry).toHaveBeenCalledTimes(1);
  expect(reload).not.toHaveBeenCalled();
  expect(onMigrate(retry)).toEqual([true]);
});

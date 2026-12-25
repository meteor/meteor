const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(
  path.resolve(__dirname, '../../../packages/react-fast-refresh/client.js'), 'utf8',
);

test.each(['production', 'development'])('React Refresh in a %s client with HMR', NODE_ENV => {
  const onRequire = jest.fn();
  const context = {
    module: { hot: { onRequire } },
    process: { env: { NODE_ENV } },
    __meteor_runtime_config__: { reactFastRefreshEnabled: true },
    window: {},
    require: jest.fn(() => jest.fn()),
  };
  vm.runInNewContext(source, context);
  if (onRequire.mock.calls.length) {
    onRequire.mock.calls[0][0].before(context.module);
  } else {
    context.window.___INIT_METEOR_FAST_REFRESH(context.module);
  }
  expect(onRequire).toHaveBeenCalledTimes(NODE_ENV === 'development' ? 1 : 0);
  expect(context.require).toHaveBeenCalledTimes(NODE_ENV === 'development' ? 1 : 0);
});

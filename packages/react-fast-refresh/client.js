var enabled = __meteor_runtime_config__ &&
  __meteor_runtime_config__.reactFastRefreshEnabled;
// A test host can expose module.hot with a production client bundle.
// The production react-refresh runtime throws as soon as it is imported.
var hmrEnabled = !!module.hot && process.env.NODE_ENV !== 'production';
var setupModule;

function init(module) {
  if (!hmrEnabled) {
    return;
  }

  setupModule = setupModule || require('./client-runtime.js');
  setupModule(module);
}

if (
  hmrEnabled &&
  enabled
) {
  var inBefore = false;
  module.hot.onRequire({
    before: function (module) {
      if (inBefore) {
        // This is a module required while loading the react refresh runtime
        // Do not initialize it to avoid an infinite loop 
        return;
      }

      inBefore = true;
      init(module);
      inBefore = false;
    }
  });

  window.___INIT_METEOR_FAST_REFRESH = function () {};
} else {
  window.___INIT_METEOR_FAST_REFRESH = init;
}

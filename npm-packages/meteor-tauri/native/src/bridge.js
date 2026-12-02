// Loaded by Meteor's native boilerplate as /cordova.js, before package startup.
(() => {
  const invoke = (name, args) => window.__TAURI__.core.invoke('plugin:meteor-webapp|' + name, args);
  const errors = [];
  let notify;
  let checking;
  let retry;
  let delay = 1000;
  function report(error) { errors.forEach(fn => fn(error)); }

  function checkForUpdates() {
    clearTimeout(retry);
    if (checking) return checking;
    checking = invoke('check_for_updates').then(ready => {
      delay = 1000;
      if (ready && notify) notify();
    }).catch(error => {
      report(error);
      if (!String(error).includes('incompatible manifest')) {
        retry = setTimeout(checkForUpdates, delay);
        delay = Math.min(delay * 2, 60000);
      }
    }).finally(() => { checking = null; });
    return checking;
  }
  window.WebAppLocalServer = {
    isTauri: true,
    onError(callback) { errors.push(callback); },
    onNewVersionReady(callback) { notify = callback; },
    checkForUpdates,
    switchToPendingVersion(callback) { invoke('switch_pending_version').then(callback).catch(report); },
    startupDidComplete() {
      const version = __meteor_runtime_config__.autoupdate.versions['web.cordova'].version;
      invoke('startup_did_complete', { version }).catch(report);
    },
  };
  document.addEventListener('DOMContentLoaded', () => document.dispatchEvent(new Event('deviceready')), { once: true });
})();

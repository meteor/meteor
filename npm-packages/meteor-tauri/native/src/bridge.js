// Loaded by Meteor's native boilerplate as /cordova.js, before package startup.
(() => {
  const invoke = (name, args) => window.__TAURI__.core.invoke('plugin:meteor-webapp|' + name, args);
  const errors = [];
  let notify;
  let checking;
  let checkAgain = false;
  let retry;
  let delay = 1000;
  function report(error) { errors.forEach(fn => fn(error)); }

  // Reload waits for this same callback once migration starts. A failed
  // selection write leaves the staged program intact, so retry the write
  // rather than asking Reload to start a second migration.
  function persist(command, args, done, wait = 1000) {
    invoke(command, args).then(done, error => {
      report(error);
      setTimeout(() => persist(command, args, done, Math.min(wait * 2, 60000)), wait);
    });
  }

  function checkForUpdates() {
    clearTimeout(retry);
    if (checking) {
      // An announcement can arrive after the server answered this request
      // but before the native side finishes processing the response.
      checkAgain = true;
      return checking;
    }
    checking = invoke('check_for_updates').then(ready => {
      delay = 1000;
      if (ready && notify) {
        checkAgain = false;
        notify();
      }
    }).catch(error => {
      report(error);
      if (!String(error).includes('incompatible manifest')) {
        retry = setTimeout(checkForUpdates, delay);
        delay = Math.min(delay * 2, 60000);
      }
    }).finally(() => {
      checking = null;
      if (checkAgain) {
        checkAgain = false;
        return checkForUpdates();
      }
    });
    return checking;
  }
  window.WebAppLocalServer = {
    isTauri: true,
    platform: __meteor_runtime_config__.tauriPlatform,
    onError(callback) { errors.push(callback); },
    onNewVersionReady(callback) { notify = callback; },
    checkForUpdates,
    switchToPendingVersion(callback) { persist('switch_pending_version', undefined, callback); },
    startupDidComplete() {
      const version = __meteor_runtime_config__.autoupdate.versions['web.cordova'].version;
      persist('startup_did_complete', { version });
    },
  };
  document.addEventListener('DOMContentLoaded', () => document.dispatchEvent(new Event('deviceready')), { once: true });
})();

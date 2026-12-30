// Loaded after @capacitor/core's browser distribution and before Meteor startup.
(() => {
  const plugin = capacitorExports.registerPlugin('CapacitorMeteorWebApp');
  window.WebAppLocalServer = {
    startupDidComplete(callback) {
      const version = window.__meteor_runtime_config__?.autoupdate?.versions?.['web.cordova']?.version;
      return plugin.startupDidComplete({ version }).then(callback);
    },
    checkForUpdates(callback, onError) {
      // Automatic Meteor checks have no callbacks. Manual checks must settle
      // even when the update feed is unavailable.
      return plugin.checkForUpdates().then(callback, onError || console.error);
    },
    onNewVersionReady(callback) {
      return plugin.addListener('updateAvailable', event => callback(event.version));
    },
    switchToPendingVersion(callback, onError) {
      return plugin.reload().then(({ switched }) => {
        // The bundle service reloads windows itself when it changes the root.
        if (!switched) callback?.();
      }).catch(onError || console.error);
    },
    onError(callback) {
      return plugin.addListener('error', event => callback(new Error(event.message)));
    },
  };
})();

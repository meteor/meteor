/**
 * @module capacitor_client
 * @description Client-side runtime flags for the capacitor package.
 */

import { Meteor } from 'meteor/meteor';

export function detectIsCapacitorRuntime(runtime = globalThis) {
  if (!Meteor.isCordova || !runtime?.Capacitor) return false;
  if (typeof runtime.Capacitor.isNativePlatform === 'function') {
    return !!runtime.Capacitor.isNativePlatform();
  }
  // In direct-server mode the Electron preload declares its custom platform
  // before the app imports @capacitor/core and installs isNativePlatform().
  return runtime.CapacitorCustomPlatform?.name === 'electron';
}

Meteor.isCapacitor = detectIsCapacitorRuntime();

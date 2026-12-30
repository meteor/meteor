import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { defineElectronPlugin } from '@capawesome/capacitor-electron/plugin';
import updater from './updater.cjs';

export const CapacitorMeteorWebApp = defineElectronPlugin({
  name: 'CapacitorMeteorWebApp',
  methods: ['getCurrentVersion', 'isUpdateAvailable', 'checkForUpdates', 'reload', 'startupDidComplete'],
}, class {
  constructor(context) { this.context = context; }

  load() {
    const project = app.getAppPath();
    this.metadata = JSON.parse(fs.readFileSync(path.join(project, 'generated/meteor-runtime.json'), 'utf8'));
    if (!this.metadata.hcp || process.env.CAPACITOR_ELECTRON_DEV_SERVER_URL) return;
    this.updater = new updater.DesktopUpdater({
      bundledDir: path.join(project, 'app'),
      directory: path.join(app.getPath('userData'), 'meteor-web-bundles'),
      metadata: this.metadata, services: this.context.services, notify: this.context.notifyListeners,
    });
    this.updater.start();
  }

  getCurrentVersion() { return { version: this.updater?.state.current || this.metadata.version }; }
  isUpdateAvailable() { return { available: !!this.updater?.state.pending }; }
  startupDidComplete({ version } = {}) {
    if (version && this.updater?.state.current === version) this.updater.confirm();
  }
  reload() { return { switched: this.updater?.activate() === true }; }
  async checkForUpdates() {
    try { await this.updater?.check(); }
    catch (error) {
      this.context.notifyListeners('error', { message: error.message });
      throw error;
    }
  }
});

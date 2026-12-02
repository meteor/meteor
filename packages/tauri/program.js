import path from 'node:path';
import { Boilerplate } from 'meteor/boilerplate-generator';
import { WebAppHashing } from 'meteor/webapp-hashing';

export const arch = 'web.cordova';

export async function desktopProgram({ program, directory, appId, settings, serverUrl, production }) {
  const version = process.env.AUTOUPDATE_VERSION ||
    WebAppHashing.calculateClientHash(program.manifest, null, { PUBLIC_SETTINGS: settings });
  const compatibility = 'meteor-tauri/1:' + (settings?.tauriNativeVersion ?? '1');
  const runtime = {
    ROOT_URL: serverUrl, DDP_DEFAULT_CONNECTION_URL: serverUrl, ROOT_URL_PATH_PREFIX: '',
    meteorEnv: { NODE_ENV: production ? 'production' : 'development' },
    PUBLIC_SETTINGS: settings, appId, autoupdate: { versions: { [arch]: { version } } },
  };
  const page = new Boilerplate(arch, program.manifest, {
    pathMapper: file => path.join(directory, file),
    baseDataExtension: { meteorRuntimeConfig: JSON.stringify(encodeURIComponent(JSON.stringify(runtime))),
      rootUrlPathPrefix: '', inlineScriptsAllowed: true, htmlAttributes: {} },
  });
  return { format: program.format, manifest: program.manifest, version, appId, compatibility,
    index: await page.toHTMLAsync() };
}

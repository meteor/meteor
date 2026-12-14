import {
  createCordovaFallbackExtension,
  createToolExtensionRegistry,
} from './registry.js';

export function getPackageToolExtensions(packageName, info, tropohouse, loaded) {
  const metadata = info.packageSource || loaded || (tropohouse &&
    require('../isobuild/isopack.js').Isopack.readMetadataFromDirectory(
      tropohouse.packagePath(packageName, info.version)).metadata);
  return (metadata?.toolExtensions || []).map(extension => ({ ...extension, packageName }));
}

export async function createRegistryForProject(projectContext, {
  includeCordovaFallback = true,
} = {}) {
  const extensions = [];

  if (includeCordovaFallback) {
    extensions.push(createCordovaFallbackExtension());
  }

  if (projectContext?.isopackCache) {
    extensions.push(...projectContext.isopackCache.getToolExtensions());
  } else if (projectContext?.packageMap) {
    await projectContext.packageMap.eachPackage((name, info) => {
      extensions.push(...getPackageToolExtensions(name, info, projectContext.tropohouse));
    });
  }

  return createToolExtensionRegistry({ extensions });
}

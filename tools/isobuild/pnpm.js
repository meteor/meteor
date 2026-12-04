import { wrap } from "optimism";
import { pathBasename, pathDirname, pathJoin } from "../fs/files";
import { optimisticReadFile, optimisticStatOrNull } from "../fs/optimistic";

// Workspace apps share the installation manifest at the workspace root.
export const hasPnpmModules = wrap(dir => {
  const manifest = pathJoin(dir, "node_modules", ".modules.yaml");
  if (optimisticStatOrNull(manifest)?.isFile()) return true;
  const parent = pathDirname(dir);
  return parent !== dir && hasPnpmModules(parent);
});

export const isPnpmStore = wrap(dir => {
  const lock = pathJoin(dir, "lock.yaml");
  return optimisticStatOrNull(lock)?.isFile() &&
    !optimisticStatOrNull(pathJoin(dir, "package.json")) &&
    /^lockfileVersion:/m.test(optimisticReadFile(lock, "utf8"));
});

// Each instance has its own node_modules with the package and its dependency
// links as siblings. A custom virtualStoreDir has the same layout.
export function getPnpmStore(path) {
  let index = path.lastIndexOf("/node_modules/");
  while (index >= 0) {
    const instance = path.slice(0, index);
    const store = pathDirname(instance);
    if (isPnpmStore(store)) return store;
    index = instance.lastIndexOf("/node_modules/");
  }
  return null;
}

export function getPnpmInstance(packageDir) {
  let modules = pathDirname(packageDir);
  if (pathBasename(modules).startsWith("@")) modules = pathDirname(modules);
  if (pathBasename(modules) !== "node_modules") return null;
  const instance = pathDirname(modules);
  return isPnpmStore(pathDirname(instance)) ? instance : null;
}

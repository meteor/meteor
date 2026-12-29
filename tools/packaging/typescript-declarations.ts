import type { FilesBoundary } from "./types";

const files = require("../fs/files") as FilesBoundary;

export const TYPES_BUILD_DIR = ".types-build";

export interface MissingTypeDeclaration {
  label: string;
  sourcePath: string;
  declarationPath: string;
}

export interface TypeScriptDeclarationPackageSource {
  typesDir?: string | null;
  typesEntry: string;
  typesModules?: Record<string, string> | null;
}

export interface UsePrebuiltTypeScriptDeclarationsResult {
  ok: boolean;
  missing: MissingTypeDeclaration[];
}

function normalizeSourcePath(sourcePath: string): string {
  return sourcePath.replace(/^\.\//, "");
}

/**
 * Compute the emitted .d.ts path inside the build directory for a TypeScript source file.
 */
export function declarationPathForSource(
  sourcePath: string,
  typesBuildDir: string = TYPES_BUILD_DIR
): string {
  return `${typesBuildDir}/${normalizeSourcePath(sourcePath).replace(/\.tsx?$/, "")}.d.ts`;
}

/**
 * Validate declarations emitted by the initial publish and rewrite a
 * PackageSource to directory mode. The mutation is atomic: callers never see
 * metadata that points at a partially populated declaration directory.
 */
export function usePrebuiltTypeScriptDeclarations(
  packageSource: TypeScriptDeclarationPackageSource,
  packageDir: string,
  typesBuildDir: string = TYPES_BUILD_DIR
): UsePrebuiltTypeScriptDeclarationsResult {
  const entry = normalizeSourcePath(packageSource.typesEntry);
  const rewrittenEntry = declarationPathForSource(entry, typesBuildDir);
  const rewrittenModules: Record<string, string> | null =
    packageSource.typesModules ? {} : null;
  const missing: MissingTypeDeclaration[] = [];

  const checkDeclaration = (
    label: string,
    sourcePath: string,
    declarationPath: string
  ): void => {
    if (!files.exists(files.pathJoin(packageDir, declarationPath))) {
      missing.push({
        label,
        sourcePath: normalizeSourcePath(sourcePath),
        declarationPath,
      });
    }
  };

  checkDeclaration("entry", entry, rewrittenEntry);

  if (packageSource.typesModules && rewrittenModules) {
    Object.entries(packageSource.typesModules).forEach(
      ([moduleName, modulePath]) => {
        const declarationPath = declarationPathForSource(
          modulePath,
          typesBuildDir
        );
        rewrittenModules[moduleName] = declarationPath;
        checkDeclaration(`modules.${moduleName}`, modulePath, declarationPath);
      }
    );
  }

  if (missing.length > 0) {
    return { ok: false, missing };
  }

  packageSource.typesDir = typesBuildDir;
  packageSource.typesEntry = rewrittenEntry;
  if (rewrittenModules) {
    packageSource.typesModules = rewrittenModules;
  }

  return { ok: true, missing: [] };
}

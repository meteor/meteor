import type { FilesBoundary } from "./types";

const defaultFiles = require("../fs/files") as FilesBoundary;

const DECLARATION_FILE_PATTERN = /\.d\.ts(?:\.map)?$/;

export interface AddTypeDeclarationSourcesOptions {
  packageDir: string;
  typesDir: string | null | undefined;
  typesEntry?: string | null;
  typesModules?: Record<string, string> | null;
  sourceFiles: string[];
  fileSystem?: FilesBoundary;
}

export type AddTypeDeclarationSourcesResult =
  | {
      ok: true;
      declarationSources: string[];
      sourceFiles: string[];
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Make directory-mode declaration files an explicit part of a package source
 * bundle instead of relying on their incidental presence in isopack watch
 * sets. Returns package-root-relative, standard-format paths.
 */
export function addTypeDeclarationSources({
  packageDir,
  typesDir,
  typesEntry,
  typesModules,
  sourceFiles,
  fileSystem = defaultFiles,
}: AddTypeDeclarationSourcesOptions): AddTypeDeclarationSourcesResult {
  if (!typesDir) {
    return {
      ok: true,
      declarationSources: [],
      sourceFiles: [...sourceFiles],
    };
  }

  const absoluteTypesDir = fileSystem.pathResolve(packageDir, typesDir);
  if (!fileSystem.containsPath(packageDir, absoluteTypesDir)) {
    return {
      ok: false,
      error:
        `api.types(): declaration directory "${typesDir}" resolves outside ` +
        "the package root.",
    };
  }

  const declarationSources: string[] = [];

  const visit = (absoluteDir: string): void => {
    for (const entry of fileSystem.readdirWithTypes(absoluteDir)) {
      const absolutePath = fileSystem.pathJoin(absoluteDir, entry.name);
      if (entry.isDirectory()) {
        visit(absolutePath);
      } else if (entry.isFile() && DECLARATION_FILE_PATTERN.test(entry.name)) {
        declarationSources.push(
          fileSystem.convertToStandardPath(
            fileSystem.pathRelative(packageDir, absolutePath)
          )
        );
      }
    }
  };

  try {
    visit(absoluteTypesDir);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      error:
        `api.types(): declaration directory "${typesDir}" is missing or ` +
        `unreadable: ${message}`,
    };
  }

  declarationSources.sort();
  if (!declarationSources.some((declarationPath) => declarationPath.endsWith(".d.ts"))) {
    return {
      ok: false,
      error:
        `api.types(): declaration directory "${typesDir}" contains no ` +
        ".d.ts files.",
    };
  }

  const expectedDeclarations = Array.from(
    new Set(
      [typesEntry, ...Object.values(typesModules || {})]
        .filter((item): item is string => Boolean(item))
        .map((item) =>
          fileSystem.convertToStandardPath(item.replace(/^\.\//, ""))
        )
    )
  );
  const declarationSet = new Set(declarationSources);
  const missingDeclarations = expectedDeclarations.filter(
    (declarationPath) => !declarationSet.has(declarationPath)
  );
  if (missingDeclarations.length > 0) {
    return {
      ok: false,
      error:
        `api.types(): declaration directory "${typesDir}" is missing expected files: ` +
        `${missingDeclarations.join(", ")}.`,
    };
  }

  return {
    ok: true,
    declarationSources,
    sourceFiles: Array.from(new Set([...sourceFiles, ...declarationSources])),
  };
}

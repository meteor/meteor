/**
 * Typed wrapper around the shared package-version-parser implementation.
 */

export interface SimpleVersionConstraint {
  type: "any-reasonable" | "compatible-with" | "exactly";
  versionString: string | null;
  test?: (version: string) => boolean;
}

export interface VersionConstraintInstance {
  raw: string;
  override?: boolean;
  alternatives: SimpleVersionConstraint[];
}

export interface PackageConstraintInstance {
  package: string;
  constraintString: string;
  versionConstraint: VersionConstraintInstance;
  toString(): string;
}

export interface PackageVersionInstance {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<string | number>;
  wrapNum: number;
  build: string[];
  raw: string;
  version: string;
  semver: string;
}

export interface PackageVersionParserModule {
  new (versionString: string): PackageVersionInstance;
  PackageVersion: PackageVersionParserModule;
  VersionConstraint: new (constraintString?: string | null) => VersionConstraintInstance;
  PackageConstraint: new (
    part1: string,
    part2?: string | VersionConstraintInstance
  ) => PackageConstraintInstance;
  parse(versionString: string): PackageVersionInstance;
  versionMagnitude(versionString: string): number;
  lessThan(
    versionOne: string | PackageVersionInstance,
    versionTwo: string | PackageVersionInstance
  ): boolean;
  majorVersion(versionString: string): number;
  compare(
    versionOne: string | PackageVersionInstance,
    versionTwo: string | PackageVersionInstance
  ): number;
  getValidServerVersion(meteorVersionString: string): string;
  parseVersionConstraint(
    constraintString?: string | null
  ): VersionConstraintInstance;
  parsePackageConstraint(
    part1: string,
    part2?: string | VersionConstraintInstance
  ): PackageConstraintInstance;
  validatePackageName(
    packageName: string,
    options?: { detailedColonExplanation?: boolean }
  ): void;
  invalidFirstFormatConstraint(validConstraint?: string | null): boolean;
  removeBuildID(versionString: string): string;
}

const rawParser =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("../../packages/package-version-parser/package-version-parser.js") as PackageVersionParserModule;

export const PackageVersion = rawParser.PackageVersion;
export const VersionConstraint = rawParser.VersionConstraint;
export const PackageConstraint = rawParser.PackageConstraint;
export const parse = rawParser.parse;
export const versionMagnitude = rawParser.versionMagnitude;
export const lessThan = rawParser.lessThan;
export const majorVersion = rawParser.majorVersion;
export const compare = rawParser.compare;
export const getValidServerVersion = rawParser.getValidServerVersion;
export const parseVersionConstraint = rawParser.parseVersionConstraint;
export const parsePackageConstraint = rawParser.parsePackageConstraint;
export const validatePackageName = rawParser.validatePackageName;
export const invalidFirstFormatConstraint =
  rawParser.invalidFirstFormatConstraint;
export const removeBuildID = rawParser.removeBuildID;

export default rawParser;

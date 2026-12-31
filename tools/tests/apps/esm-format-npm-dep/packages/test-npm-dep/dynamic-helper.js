export async function readDynamicPackageScope() {
  const asset = await Assets.getTextAsync('scope.txt');
  const padded = Npm.require('left-pad')('d', 3, '-');
  return `${asset.trim()}:${padded}`;
}

export async function readDynamicAppScope() {
  const asset = await Assets.getTextAsync('scope.txt');
  return asset.trim();
}

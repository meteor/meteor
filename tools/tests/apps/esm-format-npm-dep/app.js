Meteor.startup(async function () {
  const padded = await readPackageScope();
  console.log('PACKAGE_CALLBACK_NPM ' + padded);
  const asset = await Assets.getTextAsync('scope.txt');
  console.log('APP_STARTUP_ASSET ' + asset.trim());
});

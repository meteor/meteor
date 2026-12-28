import appLeftPad from 'left-pad';

Meteor.startup(async function () {
  console.log('APP_IMPORT_NPM ' + appLeftPad('a'));
  const padded = await readPackageScope();
  console.log('PACKAGE_CALLBACK_NPM ' + padded);
  const asset = await Assets.getTextAsync('scope.txt');
  console.log('APP_STARTUP_ASSET ' + asset.trim());
  const { readDynamicAppScope } = await import('./dynamic-app.js');
  console.log('APP_DYNAMIC_ASSET ' + (await readDynamicAppScope()));
});

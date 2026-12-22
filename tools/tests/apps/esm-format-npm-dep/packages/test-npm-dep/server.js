// Runs during deferred package initialization, when Npm.require() must
// resolve against this package's own node_modules.
const leftPad = Npm.require('left-pad');
console.log('NPM_DEP_OK ' + leftPad('x', 3, '-'));

// Startup runs after the package initialization queue has drained.
Meteor.startup(async function () {
  const asset = await Assets.getTextAsync('scope.txt');
  console.log('PACKAGE_STARTUP_ASSET ' + asset.trim());
  const pad = Npm.require('left-pad');
  console.log('PACKAGE_STARTUP_NPM ' + pad('x', 3, '-'));
});

// The app calls this export from its own async context, like a request
// handler calling into a package to render a template.
readPackageScope = async function () {
  const text = await new Promise((resolve, reject) => {
    Assets.getTextAsync('scope.txt', (err, data) => err ? reject(err) : resolve(data));
  });
  console.log('PACKAGE_CALLBACK_ASSET ' + text.trim());
  return Npm.require('left-pad')('y', 3, '-');
};

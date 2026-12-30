var resolveUrlsFromRoot = require("./css-urls.js").resolveUrlsFromRoot;

var doc = document;
var head = doc.getElementsByTagName("head").item(0);

// Pass { urlsFromRoot: true } if the URLs in the CSS are relative to the root of
// the app, as they are after minification, and not to the current page.
exports.addStyles = function (css, options) {
  if (options && options.urlsFromRoot) {
    css = resolveUrlsFromRoot(
      css,
      // Cordova serves the assets of the app without the path prefix.
      Meteor.isCordova ? "" : __meteor_runtime_config__.ROOT_URL_PATH_PREFIX
    );
  }

  var style = doc.createElement("style");

  style.setAttribute("type", "text/css");

  // https://msdn.microsoft.com/en-us/library/ms535871(v=vs.85).aspx
  var internetExplorerSheetObject =
    style.sheet || // Edge/IE11.
    style.styleSheet; // Older IEs.

  if (internetExplorerSheetObject) {
    internetExplorerSheetObject.cssText = css;
  } else {
    style.appendChild(doc.createTextNode(css));
  }

  return head.appendChild(style);
};

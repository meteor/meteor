export function cssToCommonJS(
  css: string,
  // Whether the URLs in the CSS are relative to the root of the app, which is
  // how the CSS minifier leaves them.
  { urlsFromRoot = false } = {},
) {
  return [
    'module.exports = require("meteor/modules").addStyles(',
    "  " + JSON.stringify(css) + (urlsFromRoot ? "," : ""),
    ...(urlsFromRoot ? ["  { urlsFromRoot: true }"] : []),
    ");",
    ""
  ].join("\n");
}

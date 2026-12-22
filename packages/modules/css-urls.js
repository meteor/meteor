// Matches comments and strings as well as url() values, so that text that only
// looks like a url() inside a comment or a string is left alone.
var tokenRegExp = new RegExp([
  "/\\*[\\s\\S]*?\\*/",
  "[\\w-]url\\(", // Another function, such as my-url().
  "(url\\(\\s*)(" + [
    '"[^"\\\\]*(?:\\\\[\\s\\S][^"\\\\]*)*"',
    "'[^'\\\\]*(?:\\\\[\\s\\S][^'\\\\]*)*'",
    "[^\\s\"'()\\\\]*(?:\\\\[\\s\\S][^\\s\"'()\\\\]*)*"
  ].join("|") + ")(?=\\s*\\))",
  '"[^"\\\\]*(?:\\\\[\\s\\S][^"\\\\]*)*"',
  "'[^'\\\\]*(?:\\\\[\\s\\S][^'\\\\]*)*'"
].join("|"), "gi");

// URLs that do not depend on where the stylesheet is: absolute URLs (including
// data: URIs), absolute paths, fragments, and empty URLs.
var absoluteRegExp = /^\s*(?:[a-z][a-z0-9+.-]*:|\/|#|$)/i;

// CSS can write any character as an escape: "\23 icon" is "#icon".
function unescapeCss(value) {
  return value.replace(/\\(?:([0-9a-f]{1,6})\s?|([\s\S]))/gi, function (_, hex, char) {
    return hex ? String.fromCharCode(parseInt(hex, 16)) : char;
  });
}

// The CSS minifier makes the URLs in a stylesheet relative to the root of the
// app, because the path prefix of ROOT_URL is not known at build time. That is
// right for the merged stylesheet, which is served from the root, but relative
// URLs in a <style> element are resolved against the URL of the current page.
// At runtime the path prefix is known, so the URLs can be made absolute again.
exports.resolveUrlsFromRoot = function (css, pathPrefix) {
  // The prefix may end up in an unquoted url().
  var root = (pathPrefix || "").replace(/[\s"'()\\]/g, "\\$&") + "/";

  return css.replace(tokenRegExp, function (token, start, value) {
    if (! start) {
      return token;
    }
    var quote = /^["']/.test(value) ? value.charAt(0) : "";
    var url = value.slice(quote.length);
    return absoluteRegExp.test(unescapeCss(quote ? url.slice(0, -1) : url))
      ? token
      : start + quote + root + url;
  });
};

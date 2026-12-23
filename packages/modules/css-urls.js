// Comments and strings are matched as well as url() values, so that text that only
// looks like a url() inside one of them is left alone. As in the browser, a string
// also ends at a line break, unless the line break is part of an escape.
var doubleQuoted = /"[^"\\\n]*(?:\\(?:[0-9a-f]{1,6}\n|[\s\S])[^"\\\n]*)*"?/.source;
var singleQuoted = doubleQuoted.replace(/"/g, "'");
// Without quotes, everything up to the closing parenthesis belongs to the URL.
var unquoted = /(?![ \t\n"'])[^)\\]*(?:\\[\s\S][^)\\]*)*/.source;

var tokenRegExp = new RegExp([
  /\/\*[\s\S]*?(?:\*\/|$)/.source,
  /\\[\s\S]/.source, // An escape, such as the quotes in .content-\[\'\'\].
  /[\w-]url\(/.source, // Another function, such as my-url().
  "(url\\([ \\t\\n]*)(" + [doubleQuoted, singleQuoted, unquoted].join("|") + ")",
  doubleQuoted,
  singleQuoted
].join("|"), "gi");

// CSS can write any character as an escape: "\23 icon" is "#icon".
var cssEscape = /\\(?:([0-9a-f]{1,6})[ \t\n]?|\n|([\s\S]))/.source;
var escapeRegExp = new RegExp(cssEscape, "gi");
var firstCharRegExp = new RegExp("^(?:" + cssEscape + "|[\\s\\S])", "i");

// URLs that do not depend on where the stylesheet is: absolute URLs (including
// data: URIs), absolute paths, and fragments. Browsers read a backslash as a slash.
var absoluteRegExp = /^(?:[a-z][a-z0-9+.-]*:|[/\\#])/i;

function unescapeCss(value) {
  return value.replace(escapeRegExp, function (_, hex, char) {
    // The exact value only matters for ASCII characters. An escaped zero is not
    // one of them, because CSS turns it into U+FFFD.
    return hex
      ? String.fromCharCode(Math.min(parseInt(hex, 16) || 0xFFFF, 0xFFFF))
      : char || "";
  });
}

// The CSS minifier makes the URLs in a stylesheet relative to the root of the
// app, because the path prefix of ROOT_URL is not known at build time. That is
// right for the merged stylesheet, which is served from the root, but relative
// URLs in a <style> element are resolved against the URL of the current page.
// At runtime the path prefix is known, so the URLs can be made absolute again.
exports.resolveUrlsFromRoot = function (css, pathPrefix) {
  // The prefix may end up in an unquoted url().
  // A trailing slash is dropped, so that "/" cannot turn into a "//host" URL.
  var root = (pathPrefix || "")
    .replace(/\/+$/, "")
    .replace(/[\s"'()\\]/g, "\\$&") + "/";

  // Browsers do the same with line breaks before they parse CSS.
  return css.replace(/\r\n?|\f/g, "\n").replace(tokenRegExp, function (token, start, value) {
    if (! start) {
      return token;
    }
    var quote = /^["']?/.exec(value)[0];
    var url = value.slice(quote.length); // Including the closing quote.
    var char;
    start += quote;

    // Browsers ignore spaces and control characters in front of a URL, but not in
    // the middle of it, so the root has to come after them.
    while ((char = firstCharRegExp.exec(url)) && unescapeCss(char[0]) <= " ") {
      start += char[0];
      url = url.slice(char[0].length);
    }

    // An empty URL does not depend on where the stylesheet is either. Tabs and line
    // breaks are ignored everywhere in a URL.
    return url === quote || absoluteRegExp.test(unescapeCss(url).replace(/[\t\r\n]+/g, ""))
      ? token
      : start + root + url;
  });
};

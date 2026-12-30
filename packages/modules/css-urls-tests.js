var resolveUrlsFromRoot = require("./css-urls.js").resolveUrlsFromRoot;
var addStyles = require("./css.js").addStyles;

Tinytest.add("modules - css urls - relative URLs are resolved from the root", function (test) {
  var css = "a { background: url(a.png), url( 'b.png' ), URL(\"c d.svg#icon\") }";

  test.equal(
    resolveUrlsFromRoot(css),
    "a { background: url(/a.png), url( '/b.png' ), URL(\"/c d.svg#icon\") }"
  );
  test.equal(
    resolveUrlsFromRoot(css, "/myapp"),
    "a { background: url(/myapp/a.png), url( '/myapp/b.png' ), URL(\"/myapp/c d.svg#icon\") }"
  );

  // Browsers ignore spaces in front of a URL, so the root has to come after them.
  test.equal(
    resolveUrlsFromRoot("a { background: url(' a.png'), url('\\9 b.png'), url(\\20 c.png) }", "/myapp"),
    "a { background: url(' /myapp/a.png'), url('\\9 /myapp/b.png'), url(\\20 /myapp/c.png) }"
  );

  // The URL does not have to be the only thing between the parentheses.
  test.equal(
    resolveUrlsFromRoot("a { background: url('a.png' cross-origin(anonymous)) }"),
    "a { background: url('/a.png' cross-origin(anonymous)) }"
  );

  // Neither a no-break space nor an escape above 0xFFFF is special in CSS.
  test.equal(
    resolveUrlsFromRoot("a { background: url(\u00a0a.png), url(\\10023 b.png) }"),
    "a { background: url(/\u00a0a.png), url(/\\10023 b.png) }"
  );
});

Tinytest.add("modules - css urls - trailing slashes in the path prefix are ignored", function (test) {
  var css = "a { background: url(a.png) }";

  test.equal(resolveUrlsFromRoot(css, "/"), "a { background: url(/a.png) }");
  test.equal(resolveUrlsFromRoot(css, "/myapp/"), "a { background: url(/myapp/a.png) }");
});

Tinytest.add("modules - css urls - addStyles adds the path prefix of ROOT_URL", function (test) {
  var config = __meteor_runtime_config__;
  var prefix = config.ROOT_URL_PATH_PREFIX;
  var style;

  config.ROOT_URL_PATH_PREFIX = "/myapp";
  try {
    style = addStyles(".css-urls-test { background: url(a.png) }", { urlsFromRoot: true });
    test.equal(style.textContent, ".css-urls-test { background: url(/myapp/a.png) }");
  } finally {
    config.ROOT_URL_PATH_PREFIX = prefix;
    if (style) {
      style.parentNode.removeChild(style);
    }
  }
});

Tinytest.add("modules - css urls - other URLs are left alone", function (test) {
  [
    "url(/a.png)",
    "url(//cdn.example.com/a.png)",
    "url('https://example.com/a.png')",
    "url(data:image/png;base64,iVBORw0K=)",
    "url(\"data:image/svg+xml,<svg fill='url(#a)' style='mask:url(b)'/>\")",
    "url(#filter)",
    "url(' #filter')",
    "url('\\23 filter')", // An escaped #.
    "url(\\/a.png)",
    "url('\\\\a.png')", // Browsers read a backslash as a slash.
    "url('ht\\\ntps://example.com/a.png')", // An escaped line break.
    "url()",
    "url('')"
  ].forEach(function (url) {
    var css = "a { background: " + url + " }";
    test.equal(resolveUrlsFromRoot(css, "/myapp"), css);
  });
});

Tinytest.add("modules - css urls - comments, strings and other functions are left alone", function (test) {
  [
    "/* url(a.png) */",
    "a { content: 'url(a.png)' }",
    "a { content: \"\\\"url(a.png)\" }",
    "a { background: my-url(a.png) }"
  ].forEach(function (css) {
    test.equal(resolveUrlsFromRoot(css, "/myapp"), css);
  });

  // An apostrophe in a comment does not start a string.
  test.equal(
    resolveUrlsFromRoot("/* it's */ a { background: url(a.png) } /* it's */"),
    "/* it's */ a { background: url(/a.png) } /* it's */"
  );

  // Neither does an escaped quote, as in the class names of Tailwind CSS.
  test.equal(
    resolveUrlsFromRoot(".content-\\[\\'\\'\\] { content: '' } a { background: url(a.png) } b { content: '' }"),
    ".content-\\[\\'\\'\\] { content: '' } a { background: url(/a.png) } b { content: '' }"
  );
});

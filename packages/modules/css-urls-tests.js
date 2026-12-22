var resolveUrlsFromRoot = require("./css-urls.js").resolveUrlsFromRoot;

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

  // Neither a no-break space nor an escape above 0xFFFF is special in CSS.
  test.equal(
    resolveUrlsFromRoot("a { background: url(\u00a0a.png), url(\\10023 b.png) }"),
    "a { background: url(/\u00a0a.png), url(/\\10023 b.png) }"
  );
});

Tinytest.add("modules - css urls - other URLs are left alone", function (test) {
  [
    "url(/a.png)",
    "url(//cdn.example.com/a.png)",
    "url('https://example.com/a.png')",
    "url(data:image/png;base64,iVBORw0K=)",
    "url(\"data:image/svg+xml,<svg fill='url(#a)' style='mask:url(b)'/>\")",
    "url(#filter)",
    "url('\\23 filter')", // An escaped #.
    "url(\\/a.png)",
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
});

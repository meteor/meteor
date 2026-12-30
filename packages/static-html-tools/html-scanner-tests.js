import { scanHtmlForTags } from './html-scanner';
import { CompileError, throwCompileError } from './throw-compile-error';

Tinytest.add("static-html-tools - html scanner", function (test) {
  var testInString = function(actualStr, wantedContents) {
    if (actualStr.indexOf(wantedContents) >= 0)
      test.ok();
    else
      test.fail("Expected "+JSON.stringify(wantedContents)+
        " in "+JSON.stringify(actualStr));
  };

  var checkError = function(f, msgText, lineNum) {
    try {
      f();
    } catch (e) {
      if (! (e instanceof CompileError)) {
        throw e;
      }

      if (e.line === lineNum)
        test.ok();
      else
        test.fail("Error should have been on line " + lineNum + ", not " +
          e.line);
      testInString(e.message, msgText);
      return;
    }
    test.fail("Parse error didn't throw exception");
  };

  function scanForTest(contents) {
    return scanHtmlForTags({
      sourceName: "",
      contents: contents,
      tagNames: ["body", "head", "template"]
    });
  }

  var tag = function (tagName, contents, attribs) {
    return { tagName: tagName, contents: contents, attribs: attribs || {} };
  };

  var checkTags = function(tags, expected) {
    test.equal(tags.map(function (scanned) {
      return tag(scanned.tagName, scanned.contents, scanned.attribs);
    }), expected);
  };

  checkError(function() {
    return scanForTest("asdf");
  }, "Expected one of: <body>, <head>, <template>", 1);

  // body all on one line
  checkTags(
    scanForTest("<body>Hello</body>"),
    [tag("body", "Hello")]);

  // multi-line body, contents trimmed
  checkTags(
    scanForTest("\n\n\n<body>\n\nHello\n\n</body>\n\n\n"),
    [tag("body", "Hello")]);

  // same as previous, but with various HTML comments
  checkTags(
    scanForTest("\n<!--\n\nfoo\n-->\n<!-- -->\n"+
      "<body>\n\nHello\n\n</body>\n\n<!----\n>\n\n"),
    [tag("body", "Hello")]);

  // head and body
  checkTags(
    scanForTest("<head>\n<title>Hello</title>\n</head>\n\n<body>World</body>\n\n"),
    [tag("head", "<title>Hello</title>"), tag("body", "World")]);

  // head and body with tag whitespace
  checkTags(
    scanForTest("<head\n>\n<title>Hello</title>\n</head  >\n\n<body>World</body\n\n>\n\n"),
    [tag("head", "<title>Hello</title>"), tag("body", "World")]);

  // head, body, and template
  checkTags(
    scanForTest("<head>\n<title>Hello</title>\n</head>\n\n<body>World</body>\n\n"+
      '<template name="favoritefood">\n  pizza\n</template>\n'),
    [
      tag("head", "<title>Hello</title>"),
      tag("body", "World"),
      tag("template", "pizza", { name: "favoritefood" })
    ]);

  // one-line template
  checkTags(
    scanForTest('<template name="favoritefood">pizza</template>'),
    [tag("template", "pizza", { name: "favoritefood" })]);

  // template with other attributes
  checkTags(
    scanForTest('<template foo="bar" name="favoritefood" baz="qux">'+
      'pizza</template>'),
    [tag("template", "pizza", { foo: "bar", name: "favoritefood", baz: "qux" })]);

  // whitespace around '=' in attributes and at end of tag
  checkTags(
    scanForTest('<template foo = "bar" name  ="favoritefood" baz= "qux"  >'+
      'pizza</template\n\n>'),
    [tag("template", "pizza", { foo: "bar", name: "favoritefood", baz: "qux" })]);

  // whitespace around template name
  checkTags(
    scanForTest('<template name=" favoritefood  ">pizza</template>'),
    [tag("template", "pizza", { name: "favoritefood" })]);

  // single quotes around template name
  checkTags(
    scanForTest('<template name=\'the "cool" template\'>'+
      'pizza</template>'),
    [tag("template", "pizza", { name: 'the "cool" template' })]);

  checkTags(
    scanForTest('<body foo="bar">\n  Hello\n</body>'),
    [tag("body", "Hello", { foo: "bar" })]);

  checkTags(
    scanForTest('<head foo="bar">\n  Hello\n</head>'),
    [tag("head", "Hello", { foo: "bar" })]);

  // error cases; exact line numbers are not critical, these just reflect
  // the current implementation

  // unclosed body (error mentions body)
  checkError(function() {
    return scanForTest("\n\n<body>\n  Hello\n</body");
  }, "body", 3);

  // bad open tag
  checkError(function() {
    return scanForTest("\n\n\n<bodyd>\n  Hello\n</body>");
  }, "Expected one of: <body>, <head>, <template>", 4);
  checkError(function() {
    return scanForTest("\n\n\n\n<body foo=>\n  Hello\n</body>");
  }, "error in tag", 5);

  // unclosed tag
  checkError(function() {
    return scanForTest("\n<body>Hello");
  }, "nclosed", 2);

  checkError(function() {
    var tags = scanForTest(
      "\n\n<template>Hi</template>\n\n<template>Hi</template>");
    throwCompileError(tags[1], "Template has no 'name' attribute");
  }, "name", 5);

  // helpful doctype message
  checkError(function() {
    return scanForTest(
      '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN" '+
      '"http://www.w3.org/TR/html4/strict.dtd">'+
      '\n\n<head>\n</head>');
  }, "DOCTYPE", 1);

  // lowercase basic doctype
  checkError(function() {
    return scanForTest(
      '<!doctype html>');
  }, "DOCTYPE", 1);

  // can't mismatch quotes
  checkError(function() {
    return scanForTest('<template name="foo\'>'+
      'pizza</template>');
  }, "error in tag", 1);

  // unexpected <html> at top level
  checkError(function() {
    return scanForTest('\n<html>\n</html>');
  }, "Expected one of: <body>, <head>, <template>", 2);

});

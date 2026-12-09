import { EJSON } from './ejson';
import EJSONTest from './custom_models_for_tests';

Tinytest.add("ejson - preserves prototype-named data properties", (test) => {
  const input = JSON.parse('{"__proto__":{"owner":"synthetic"},"date":{"$date":123}}');
  const values = [
    EJSON.clone(input),
    EJSON.fromJSONValue(input),
    EJSON.fromJSONValue({ $escape: input }),
    EJSON._adjustTypesFromJSONValue({ $escape: input }),
    EJSON.toJSONValue(EJSON.fromJSONValue(input)),
  ];
  for (const value of values) {
    test.isTrue(Object.getPrototypeOf(value) === Object.prototype);
    test.isTrue(Object.prototype.hasOwnProperty.call(value, "__proto__"));
    test.equal(value.__proto__, { owner: "synthetic" });
    test.isTrue(value.owner === undefined);
  }
});

Tinytest.add('ejson - keyOrderSensitive', test => {
  test.isTrue(EJSON.equals({
    a: {b: 1, c: 2},
    d: {e: 3, f: 4},
  }, {
    d: {f: 4, e: 3},
    a: {c: 2, b: 1},
  }));

  test.isFalse(EJSON.equals({
    a: {b: 1, c: 2},
    d: {e: 3, f: 4},
  }, {
    d: {f: 4, e: 3},
    a: {c: 2, b: 1},
  }, {keyOrderSensitive: true}));

  test.isFalse(EJSON.equals({
    a: {b: 1, c: 2},
    d: {e: 3, f: 4},
  }, {
    a: {c: 2, b: 1},
    d: {f: 4, e: 3},
  }, {keyOrderSensitive: true}));
  test.isFalse(EJSON.equals({a: {}}, {a: {b: 2}}, {keyOrderSensitive: true}));
  test.isFalse(EJSON.equals({a: {b: 2}}, {a: {}}, {keyOrderSensitive: true}));
});

Tinytest.add('ejson - nesting and literal', test => {
  const d = new Date();
  const obj = {$date: d};
  const eObj = EJSON.toJSONValue(obj);
  const roundTrip = EJSON.fromJSONValue(eObj);
  test.equal(obj, roundTrip);
});

Tinytest.add('ejson - some equality tests', test => {
  test.isTrue(EJSON.equals({a: 1, b: 2, c: 3}, {a: 1, c: 3, b: 2}));
  test.isFalse(EJSON.equals({a: 1, b: 2}, {a: 1, c: 3, b: 2}));
  test.isFalse(EJSON.equals({a: 1, b: 2, c: 3}, {a: 1, b: 2}));
  test.isFalse(EJSON.equals({a: 1, b: 2, c: 3}, {a: 1, c: 3, b: 4}));
  test.isFalse(EJSON.equals({a: {}}, {a: {b: 2}}));
  test.isFalse(EJSON.equals({a: {b: 2}}, {a: {}}));
  // XXX: Object and Array were previously mistaken, which is why
  // we add some extra tests for them here
  test.isTrue(EJSON.equals([1, 2, 3, 4, 5], [1, 2, 3, 4, 5]));
  test.isFalse(EJSON.equals([1, 2, 3, 4, 5], [1, 2, 3, 4]));
  test.isFalse(EJSON.equals([1,2,3,4], {0: 1, 1: 2, 2: 3, 3: 4}));
  test.isFalse(EJSON.equals({0: 1, 1: 2, 2: 3, 3: 4}, [1,2,3,4]));
  test.isFalse(EJSON.equals({}, []));
  test.isFalse(EJSON.equals([], {}));
});

Tinytest.add('ejson - equality and falsiness', test => {
  test.isTrue(EJSON.equals(null, null));
  test.isTrue(EJSON.equals(undefined, undefined));
  test.isFalse(EJSON.equals({foo: 'foo'}, null));
  test.isFalse(EJSON.equals(null, {foo: 'foo'}));
  test.isFalse(EJSON.equals(undefined, {foo: 'foo'}));
  test.isFalse(EJSON.equals({foo: 'foo'}, undefined));
});

Tinytest.add('ejson - NaN and Inf', test => {
  test.equal(EJSON.parse('{"$InfNaN": 1}'), Infinity);
  test.equal(EJSON.parse('{"$InfNaN": -1}'), -Infinity);
  test.isTrue(Number.isNaN(EJSON.parse('{"$InfNaN": 0}')));
  test.equal(EJSON.parse(EJSON.stringify(Infinity)), Infinity);
  test.equal(EJSON.parse(EJSON.stringify(-Infinity)), -Infinity);
  test.isTrue(Number.isNaN(EJSON.parse(EJSON.stringify(NaN))));
  test.isTrue(EJSON.equals(NaN, NaN));
  test.isTrue(EJSON.equals(Infinity, Infinity));
  test.isTrue(EJSON.equals(-Infinity, -Infinity));
  test.isFalse(EJSON.equals(Infinity, -Infinity));
  test.isFalse(EJSON.equals(Infinity, NaN));
  test.isFalse(EJSON.equals(Infinity, 0));
  test.isFalse(EJSON.equals(NaN, 0));

  test.isTrue(EJSON.equals(
    EJSON.parse('{"a": {"$InfNaN": 1}}'),
    {a: Infinity}
  ));
  test.isTrue(EJSON.equals(
    EJSON.parse('{"a": {"$InfNaN": 0}}'),
    {a: NaN}
  ));
});

Tinytest.add('ejson - clone', test => {
  const cloneTest = (x, identical) => {
    const y = EJSON.clone(x);
    test.isTrue(EJSON.equals(x, y));
    test.equal(x === y, !!identical);
  };
  cloneTest(null, true);
  cloneTest(undefined, true);
  cloneTest(42, true);
  cloneTest('asdf', true);
  cloneTest([1, 2, 3]);
  cloneTest([1, 'fasdf', {foo: 42}]);
  cloneTest({x: 42, y: 'asdf'});

  function testCloneArgs(/*arguments*/) {
    const clonedArgs = EJSON.clone(arguments);
    test.equal(clonedArgs, [1, 2, 'foo', [4]]);
  };
  testCloneArgs(1, 2, 'foo', [4]);
});

Tinytest.add("ejson - clone preserves objects with a callee field", (test) => {
  const value = { callee: "incoming", name: "Ada" };
  const copy = EJSON.clone(value);
  test.isFalse(Array.isArray(copy));
  test.equal(copy, { callee: "incoming", name: "Ada" });
  test.isFalse(copy === value);

  const arrayLike = { 0: "first", length: 1, callee: null };
  test.equal(EJSON.clone(arrayLike), { 0: "first", length: 1, callee: null });
});

Tinytest.add("ejson - clone preserves nested callee objects independently", (test) => {
  const value = { people: [{ callee: "incoming", details: { name: "Ada" } }] };
  const copy = EJSON.clone(value);
  test.equal(copy, { people: [{ callee: "incoming", details: { name: "Ada" } }] });
  copy.people[0].details.name = "Grace";
  test.equal(value.people[0].details.name, "Ada");
});

Tinytest.add("ejson - stringify preserves objects with a callee field in every mode", (test) => {
  const modes = [undefined, { canonical: true }, { indent: true }, { canonical: true, indent: 2 }];
  modes.forEach((options) => {
    test.equal(JSON.parse(EJSON.stringify({ callee: "incoming", name: "Ada" }, options)), {
      callee: "incoming",
      name: "Ada",
    });
    test.equal(
      JSON.parse(EJSON.stringify({ person: { callee: "incoming", name: "Ada" } }, options)),
      {
        person: { callee: "incoming", name: "Ada" },
      },
    );
    test.equal(JSON.parse(EJSON.stringify({ 0: "first", length: 1, callee: null }, options)), {
      0: "first",
      length: 1,
      callee: null,
    });
  });
});

Tinytest.add(
  "ejson - strict and non-strict arguments retain clone and stringify behavior",
  (test) => {
    const strictArguments = function () {
      "use strict";
      return arguments;
    };
    // Function's body is not a module and deliberately creates non-strict arguments.
    const nonStrictArguments = new Function("return arguments;");
    [strictArguments, nonStrictArguments].forEach((getArguments) => {
      const value = getArguments(1, { name: "Ada" });
      const copy = EJSON.clone(value);
      test.equal(copy, [1, { name: "Ada" }]);
      copy[1].name = "Grace";
      test.equal(value[1].name, "Ada");
      test.equal(JSON.parse(EJSON.stringify(value, { canonical: true })), [1, { name: "Ada" }]);
      test.equal(JSON.parse(EJSON.stringify(value, { indent: true })), [1, { name: "Ada" }]);
    });
  },
);

Tinytest.add('ejson - stringify', test => {
  test.equal(EJSON.stringify(null), 'null');
  test.equal(EJSON.stringify(true), 'true');
  test.equal(EJSON.stringify(false), 'false');
  test.equal(EJSON.stringify(123), '123');
  test.equal(EJSON.stringify('abc'), '"abc"');

  test.equal(EJSON.stringify([1, 2, 3]),
     '[1,2,3]'
  );
  test.equal(EJSON.stringify([1, 2, 3], {indent: true}),
    '[\n  1,\n  2,\n  3\n]'
  );
  test.equal(EJSON.stringify([1, 2, 3], {canonical: false}),
    '[1,2,3]'
  );
  test.equal(EJSON.stringify([1, 2, 3], {indent: true, canonical: false}),
    '[\n  1,\n  2,\n  3\n]'
  );

  test.equal(EJSON.stringify([1, 2, 3], {indent: 4}),
    '[\n    1,\n    2,\n    3\n]'
  );
  test.equal(EJSON.stringify([1, 2, 3], {indent: '--'}),
    '[\n--1,\n--2,\n--3\n]'
  );

  test.equal(
    EJSON.stringify(
      {b: [2, {d: 4, c: 3}], a: 1},
      {canonical: true}
    ),
    '{"a":1,"b":[2,{"c":3,"d":4}]}'
  );
  test.equal(
    EJSON.stringify(
      {b: [2, {d: 4, c: 3}], a: 1},
      {
        indent: true,
        canonical: true,
      }
    ),
    '{\n' +
    '  "a": 1,\n' +
    '  "b": [\n' +
    '    2,\n' +
    '    {\n' +
    '      "c": 3,\n' +
    '      "d": 4\n' +
    '    }\n' +
    '  ]\n' +
    '}'
  );
  test.equal(
    EJSON.stringify(
      {b: [2, {d: 4, c: 3}], a: 1},
      {canonical: false}
    ),
    '{"b":[2,{"d":4,"c":3}],"a":1}'
  );
  test.equal(
    EJSON.stringify(
      {b: [2, {d: 4, c: 3}], a: 1},
      {indent: true, canonical: false}
    ),
    '{\n' +
    '  "b": [\n' +
    '    2,\n' +
    '    {\n' +
    '      "d": 4,\n' +
    '      "c": 3\n' +
    '    }\n' +
    '  ],\n' +
    '  "a": 1\n' +
    '}'
  );

  test.throws(
    () => {
      const col = new Mongo.Collection('test');
      EJSON.stringify(col)
    },
    /Converting circular structure to JSON/
  );
});

Tinytest.add('ejson - parse', test => {
  test.equal(EJSON.parse('[1,2,3]'), [1, 2, 3]);
  test.throws(
    () => { EJSON.parse(null); },
    /argument should be a string/
  );
});

Tinytest.add("ejson - regexp", test => {
  test.equal(EJSON.stringify(/foo/gi), "{\"$regexp\":\"foo\",\"$flags\":\"gi\"}");
  var d = new RegExp("foo", "gi");
  var obj = { $regexp: "foo", $flags: "gi" };

  var eObj = EJSON.toJSONValue(obj);
  var roundTrip = EJSON.fromJSONValue(eObj);
  test.equal(obj, roundTrip);
});

Tinytest.add('ejson - custom types', test => {
  const testSameConstructors = (someObj, compareWith) => {
    test.equal(someObj.constructor, compareWith.constructor);
    if (typeof someObj === 'object') {
      Object.keys(someObj).forEach(key => {
        const value = someObj[key];
        testSameConstructors(value, compareWith[key]);
      });
    }
  };

  const testReallyEqual = (someObj, compareWith) => {
    test.equal(someObj, compareWith);
    testSameConstructors(someObj, compareWith);
  };

  const testRoundTrip = (someObj) => {
    const str = EJSON.stringify(someObj);
    const roundTrip = EJSON.parse(str);
    testReallyEqual(someObj, roundTrip);
  };

  const testCustomObject = (someObj) => {
    testRoundTrip(someObj);
    testReallyEqual(someObj, EJSON.clone(someObj));
  };

  const a = new EJSONTest.Address('Montreal', 'Quebec');
  testCustomObject( {address: a} );
  // Test that difference is detected even if they
  // have similar toJSONValue results:
  const nakedA = {city: 'Montreal', state: 'Quebec'};
  test.notEqual(nakedA, a);
  test.notEqual(a, nakedA);
  const holder = new EJSONTest.Holder(nakedA);
  test.equal(holder.toJSONValue(), a.toJSONValue()); // sanity check
  test.notEqual(holder, a);
  test.notEqual(a, holder);

  const d = new Date();
  const obj = new EJSONTest.Person('John Doe', d, a);
  testCustomObject( obj );

  // Test clone is deep:
  const clone = EJSON.clone(obj);
  clone.address.city = 'Sherbrooke';
  test.notEqual( obj, clone );
});

// Verify objects with a property named "length" can be handled by the EJSON
// API properly (see https://github.com/meteor/meteor/issues/5175).
Tinytest.add('ejson - handle objects with properties named "length"', test => {
  class Widget {
    constructor() {
      this.length = 10;
    }
  }
  const widget = new Widget();

  const toJsonWidget = EJSON.toJSONValue(widget);
  test.equal(widget, toJsonWidget);

  const fromJsonWidget = EJSON.fromJSONValue(widget);
  test.equal(widget, fromJsonWidget);

  const stringifiedWidget = EJSON.stringify(widget);
  test.equal(stringifiedWidget, '{"length":10}');

  const parsedWidget = EJSON.parse('{"length":10}');
  test.equal({ length: 10 }, parsedWidget);

  test.isFalse(EJSON.isBinary(widget));

  const widget2 = new Widget();
  test.isTrue(widget, widget2);

  const clonedWidget = EJSON.clone(widget);
  test.equal(widget, clonedWidget);
});

// Base64.newBinary builds the array polyfill only when Uint8Array is missing.
// The global is hidden for one synchronous call, so no other code sees it.
const newPolyfillBinary = (bytes) => {
  const RealUint8Array = globalThis.Uint8Array;
  let binary;
  try {
    globalThis.Uint8Array = undefined;
    binary = EJSON.newBinary(bytes.length);
  } finally {
    globalThis.Uint8Array = RealUint8Array;
  }
  bytes.forEach((byte, i) => {
    binary[i] = byte;
  });
  return binary;
};

Tinytest.add("ejson - isBinary accepts only arrays marked by newBinary", (test) => {
  test.isTrue(EJSON.isBinary(newPolyfillBinary([1, 2, 3])));

  const truthyMarker = [1, 2, 3];
  truthyMarker.$Uint8ArrayPolyfill = 1;
  const lookalikes = [
    { $Uint8ArrayPolyfill: true, length: 3, 0: 1, 1: 2, 2: 3 },
    EJSON.parse('{"$Uint8ArrayPolyfill":1,"length":4294967295}'),
    Object.create(newPolyfillBinary([1, 2, 3])),
    truthyMarker,
  ];
  lookalikes.forEach((value, i) => {
    test.isFalse(EJSON.isBinary(value), `lookalike ${i}`);
  });
});

Tinytest.add(
  "ejson - a plain object with a $Uint8ArrayPolyfill key stays a plain object",
  (test) => {
    const value = EJSON.parse('{"$Uint8ArrayPolyfill":true,"length":3,"0":1,"1":2,"2":3}');
    const json = JSON.stringify(value);

    const copy = EJSON.clone(value);
    test.isTrue(Object.getPrototypeOf(copy) === Object.prototype);
    test.equal(JSON.stringify(copy), json);
    test.equal(JSON.stringify(EJSON.toJSONValue(value)), json);
    test.equal(EJSON.stringify(value), json);
    test.equal(
      EJSON.stringify(value, { canonical: true }),
      '{"$Uint8ArrayPolyfill":true,"0":1,"1":2,"2":3,"length":3}',
    );
    test.isTrue(EJSON.equals(value, EJSON.parse(json)));
    test.isFalse(EJSON.equals(value, new Uint8Array([1, 2, 3])));
  },
);

Tinytest.add("ejson - a huge length on a $Uint8ArrayPolyfill object is never walked", (test) => {
  // A DDP client can send this object as a method or subscription argument.
  const wire = '{"$Uint8ArrayPolyfill":1,"length":4294967295}';
  // Throws on the first indexed read, so code that trusts `length` fails fast
  // here instead of allocating and copying four billion elements.
  const parseGuarded = () =>
    new Proxy(EJSON.parse(wire), {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) {
          throw new Error(`read index ${key} of a plain object`);
        }
        return Reflect.get(target, key, receiver);
      },
    });

  const operations = {
    clone: () => JSON.stringify(EJSON.clone(parseGuarded())),
    toJSONValue: () => JSON.stringify(EJSON.toJSONValue(parseGuarded())),
    stringify: () => EJSON.stringify(parseGuarded()),
    canonicalStringify: () => EJSON.stringify(parseGuarded(), { canonical: true }),
    equals: () => EJSON.equals(parseGuarded(), parseGuarded()),
  };
  Object.entries(operations).forEach(([name, run]) => {
    let result;
    try {
      result = run();
    } catch (error) {
      test.fail({ type: "exception", message: `${name}: ${error.message}` });
      return;
    }
    test.equal(result, name === "equals" ? true : wire, name);
  });
});

Tinytest.add("ejson - polyfill binaries from newBinary still clone, compare and encode", (test) => {
  const binary = newPolyfillBinary([1, 2, 3]);
  test.isTrue(Array.isArray(binary));
  test.isTrue(EJSON.isBinary(binary));

  const copy = EJSON.clone(binary);
  test.isTrue(EJSON.isBinary(copy));
  test.isFalse(copy === binary);
  test.isTrue(EJSON.equals(copy, binary));
  test.isTrue(EJSON.equals(binary, new Uint8Array([1, 2, 3])));
  test.isFalse(EJSON.equals(binary, newPolyfillBinary([1, 2, 4])));
  test.isFalse(EJSON.equals(binary, [1, 2, 3]));

  const encoded = EJSON._adjustTypesToJSONValue(newPolyfillBinary([1, 2, 3]));
  test.equal(encoded, { $binary: "AQID" });
  test.isTrue(EJSON.equals(EJSON.fromJSONValue(encoded), binary));
  test.equal(
    EJSON.stringify({ binary, array: [1, 2, 3] }),
    '{"binary":{"$binary":"AQID"},"array":[1,2,3]}',
  );
});

Tinytest.add(
  "ejson - Uint8Array and EJSON.newBinary values are the supported binary inputs",
  (test) => {
    const fromNewBinary = EJSON.newBinary(3);
    [1, 2, 3].forEach((byte, i) => {
      fromNewBinary[i] = byte;
    });
    [new Uint8Array([1, 2, 3]), fromNewBinary].forEach((binary, i) => {
      test.isTrue(EJSON.isBinary(binary), `isBinary ${i}`);
      test.isTrue(EJSON.isBinary(EJSON.clone(binary)), `clone ${i}`);
      test.equal(EJSON.toJSONValue(binary), { $binary: "AQID" }, `toJSONValue ${i}`);
      test.equal(EJSON.stringify(binary), '{"$binary":"AQID"}', `stringify ${i}`);
    });
  },
);

Tinytest.add(
  "ejson - stored $binary strings written before the marker change still parse to binary",
  (test) => {
    // The wire format has always been {"$binary": <base64>}. It never carried the marker.
    const stored = '{"a":{"$binary":"AQID"},"b":[{"$binary":"c3VyZS4="}]}';
    const parsed = EJSON.parse(stored);
    test.isTrue(EJSON.isBinary(parsed.a));
    test.isTrue(EJSON.isBinary(parsed.b[0]));
    test.isTrue(EJSON.equals(parsed.a, new Uint8Array([1, 2, 3])));
    test.equal(
      Array.from(parsed.b[0]),
      Array.from("sure.", (c) => c.charCodeAt(0)),
    );
    test.equal(EJSON.stringify(parsed), stored);

    // The same string parsed under the polyfill shape still yields a marked array.
    const RealUint8Array = globalThis.Uint8Array;
    let polyfilled;
    try {
      globalThis.Uint8Array = undefined;
      polyfilled = EJSON.parse('{"$binary":"AQID"}');
    } finally {
      globalThis.Uint8Array = RealUint8Array;
    }
    test.isTrue(EJSON.isBinary(polyfilled));
    test.equal(Array.from(polyfilled), [1, 2, 3]);
  },
);

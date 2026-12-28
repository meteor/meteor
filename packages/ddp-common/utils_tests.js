function parseAndCaptureLog(message) {
  const logged = [];
  const originalDebug = Meteor._debug;
  Meteor._debug = (...args) => logged.push(args.join(' '));
  try {
    return { result: DDPCommon.parseDDP(message), logged };
  } finally {
    Meteor._debug = originalDebug;
  }
}

Tinytest.add('ddp-common - parseDDP logs only the start of a large discarded message', function (test) {
  const invalidJSON = 'a'.repeat(10000);
  const nonObject = JSON.stringify(invalidJSON);

  for (const message of [invalidJSON, nonObject]) {
    const { result, logged } = parseAndCaptureLog(message);

    test.isNull(result);
    test.length(logged, 1);
    test.isTrue(logged[0].length < 300, `logged ${logged[0].length} characters`);
    test.include(logged[0], message.slice(0, 100));
    test.include(logged[0], `(${message.length} characters)`);
  }
});

Tinytest.add('ddp-common - parseDDP logs a small discarded message in full', function (test) {
  test.equal(parseAndCaptureLog('not json').logged, [
    'Discarding message with invalid JSON not json',
  ]);
  test.equal(parseAndCaptureLog('42').logged, ['Discarding non-object DDP message 42']);
});

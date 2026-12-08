Tinytest.addAsync("oauth - pendingCredential handles Errors",
  async test => {
    const credentialToken = Random.id();

    const testError = new Error("This is a test error");
    testError.stack = 'test stack';
    await OAuth._storePendingCredential(credentialToken, testError);

    // Test that the result for the token is the expected error
    const result = await OAuth._retrievePendingCredential(credentialToken);
    test.instanceOf(result, Error);
    test.equal(result.message, testError.message);
    test.equal(result.stack, testError.stack);
  });

Tinytest.addAsync("oauth - pendingCredential handles Meteor.Errors",
  async test => {
    const credentialToken = Random.id();

    const testError = new Meteor.Error(401, "This is a test error");
    testError.stack = 'test stack';
    await OAuth._storePendingCredential(credentialToken, testError);

    // Test that the result for the token is the expected error
    const result = await OAuth._retrievePendingCredential(credentialToken);
    test.instanceOf(result, Meteor.Error);
    test.equal(result.error, testError.error);
    test.equal(result.message, testError.message);
    test.equal(result.reason, testError.reason);
    test.equal(result.stack, testError.stack);
    test.isUndefined(result.meteorError);
  });

Tinytest.addAsync("oauth - null, undefined key for pendingCredential",
  async test => {
    const cred = Random.id();
    await test.throwsAsync(() => OAuth._storePendingCredential(null, cred));
    await test.throwsAsync(() => OAuth._storePendingCredential(undefined, cred));
  });

Tinytest.addAsync("oauth - pendingCredential handles duplicate key",
  async test => {
    const key = Random.id();
    const cred = Random.id();
    await OAuth._storePendingCredential(key, cred);
    const newCred = Random.id();
    await OAuth._storePendingCredential(key, newCred);
    test.equal(await OAuth._retrievePendingCredential(key), newCred);
  });

Tinytest.addAsync("oauth - pendingCredential requires credential secret",
  async test => {
    const key = Random.id();
    const cred = Random.id();
    const secret = Random.id();
    await OAuth._storePendingCredential(key, cred, secret);
    test.equal(await OAuth._retrievePendingCredential(key), undefined);
    test.equal(await OAuth._retrievePendingCredential(key, secret), cred);
  });

Tinytest.addAsync("oauth - _endOfLoginResponse with popup loginStyle supports unspecified ROOT_URL_PATH_PREFIX",
  async test => {
    const res = {
      writeHead: () => {},
      end: content => {
        test.matches(
          content,
          /\/packages\/oauth\/end_of_popup_response\.js/
        );
      }
    };
    const details = {
      credentials: {},
      loginStyle: 'popup'
    };
    await OAuth._endOfLoginResponse(res, details);
  }
);

Tinytest.addAsync("oauth - _endOfLoginResponse with popup loginStyle supports ROOT_URL_PATH_PREFIX",
  async test => {
    const rootUrlPathPrefix = __meteor_runtime_config__.ROOT_URL_PATH_PREFIX;
    __meteor_runtime_config__.ROOT_URL_PATH_PREFIX = '/test-root-url-prefix';
    const res = {
      writeHead: () => {},
      end: content => {
        __meteor_runtime_config__.ROOT_URL_PATH_PREFIX = rootUrlPathPrefix;
        test.matches(
          content,
          /\/test-root-url-prefix\/packages\/oauth\/end_of_popup_response\.js/
        );
      }
    };
    const details = {
      credentials: {},
      loginStyle: 'popup'
    };
    await OAuth._endOfLoginResponse(res, details);
  }
);

Tinytest.addAsync("oauth - _endOfLoginResponse with redirect loginStyle supports unspecified ROOT_URL_PATH_PREFIX",
  async test => {
    const res = {
      writeHead: () => {},
      end: content => {
        test.matches(
          content,
          /\/packages\/oauth\/end_of_redirect_response\.js/
        );
      }
    };
    const details = {
      credentials: {},
      loginStyle: 'redirect',
      query: {
        state: Buffer.from(JSON.stringify({
          redirectUrl: __meteor_runtime_config__.ROOT_URL
        }), 'binary').toString('base64')
      }
    };
    await OAuth._endOfLoginResponse(res, details);
  }
);


Tinytest.addAsync("oauth - _endOfLoginResponse with redirect loginStyle supports ROOT_URL_PATH_PREFIX",
  async test => {
    const rootUrlPathPrefix = __meteor_runtime_config__.ROOT_URL_PATH_PREFIX;
    __meteor_runtime_config__.ROOT_URL_PATH_PREFIX = '/test-root-url-prefix';
    const res = {
      writeHead: () => {},
      end: content => {
        __meteor_runtime_config__.ROOT_URL_PATH_PREFIX = rootUrlPathPrefix;
        test.matches(
          content,
          /\/test-root-url-prefix\/packages\/oauth\/end_of_redirect_response\.js/
        );
      }
    };
    const details = {
      credentials: {},
      loginStyle: 'redirect',
      query: {
        state: Buffer.from(JSON.stringify({
          redirectUrl: __meteor_runtime_config__.ROOT_URL
        }), 'binary').toString('base64')
      }
    };
    await OAuth._endOfLoginResponse(res, details);
  }
);

Tinytest.addAsync('oauth - HTTP callback routing and request data', async test => {
  const serviceName = `${Random.id()}%20sso`;
  const version = Random.id();
  const url = Meteor.absoluteUrl(`_oauth/${serviceName}`);
  await ServiceConfiguration.configurations.insertAsync({ service: serviceName });
  try {
    OAuth.registerService(serviceName, version, {}, () => {});
    OAuth._requestHandlers[version] = (service, data, res) => {
      res.end(JSON.stringify(data));
    };

    const queryResponse = await fetch(url + '/?value=query');
    test.equal(await queryResponse.json(), { value: 'query' });

    for (const [headers, body, expected] of [
      [{ 'Content-Type': 'application/json' }, '{"value":"json"}', { value: 'json' }],
      [{ 'Content-Type': 'application/x-www-form-urlencoded' }, 'value[key]=form', { 'value[key]': 'form' }],
      [{}, undefined, {}],
    ]) {
      const response = await fetch(url + '/return', { method: 'POST', headers, body });
      test.equal(await response.json(), expected);
    }

    // WebApp returns 404 for missing JS resources when OAuth falls through.
    for (const path of [`_OAUTH/${serviceName}`, '_oauth', '_oauth/']) {
      const response = await fetch(Meteor.absoluteUrl(path + '?meteor_js_resource=true'));
      test.equal(response.status, 404, path);
    }
  } finally {
    delete OAuth._requestHandlers[version];
    OAuthTest.unregisterService(serviceName);
    await ServiceConfiguration.configurations.removeAsync({ service: serviceName });
  }
});

const downstreamPath = `_OAUTH/${Random.id()}`;
WebApp.handlers.post('/' + downstreamPath, (req, res) => res.json(req.body));

Tinytest.addAsync('oauth - downstream handlers receive parsed bodies on wrong-case paths', async test => {
  const url = Meteor.absoluteUrl(downstreamPath);
  for (const [headers, body, expected] of [
    [{ 'Content-Type': 'application/json' }, '{"key":"json"}', { key: 'json' }],
    [{ 'Content-Type': 'application/x-www-form-urlencoded' }, 'key=form', { key: 'form' }],
    [{}, undefined, {}],
  ]) {
    const response = await fetch(url, { method: 'POST', headers, body });
    test.equal(await response.json(), expected);
  }
});

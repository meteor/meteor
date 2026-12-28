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

Tinytest.add("oauth - _stateFromQuery accepts only a string state", test => {
  const state = { loginStyle: 'popup', credentialToken: 'token' };
  test.equal(
    OAuth._stateFromQuery({
      state: Buffer.from(JSON.stringify(state)).toString('base64'),
    }),
    state
  );

  let elementReads = 0;
  const arrayLike = new Proxy({ length: 1024 }, {
    get: (target, key) => {
      if (typeof key === 'string' && /^\d+$/.test(key)) elementReads++;
      return target[key];
    },
  });

  [arrayLike, [123, 125], 123, null, undefined].forEach(value => {
    test.throws(() => OAuth._stateFromQuery({ state: value }));
  });
  test.equal(elementReads, 0);
});

async function renderTestRedirect(redirectUrl) {
  let html;
  await OAuth._endOfLoginResponse({
    writeHead() {},
    end(content) { html = content; },
  }, {
    loginStyle: 'redirect',
    query: { state: OAuth._generateState('redirect', 'test-token', redirectUrl) },
    credentials: { token: 'test-token', secret: 'test-secret' },
  });
  return html;
}

Meteor.methods({
  async oauthTestRenderRedirect() {
    const redirectUrl = Meteor.absoluteUrl('search?title="A&B"&price=$&format=paper');
    return { html: await renderTestRedirect(redirectUrl), redirectUrl };
  },
  async oauthTestRenderCordovaPopup() {
    const state = Buffer.from(JSON.stringify({
      loginStyle: 'popup', isCordova: true, credentialToken: 'test-token',
    })).toString('base64');
    let html;
    await OAuth._renderOauthResults({
      writeHead() {},
      end(content) { html = content; },
    }, { state }, 'test-secret');
    return html;
  },
});

Tinytest.addAsync('oauth - custom origins can return to an external web app', async test => {
  const checkOrigin = OAuth._checkRedirectUrlOrigin;
  const webUrl = 'https://other.example/profile';
  const fileUrl = 'ftp://other.example/report';
  OAuth._checkRedirectUrlOrigin = url =>
    url !== webUrl && url !== fileUrl && checkOrigin(url);
  try {
    test.include(await renderTestRedirect(webUrl), 'test-secret');
    test.notInclude(await renderTestRedirect(fileUrl), 'test-secret');
  } finally {
    OAuth._checkRedirectUrlOrigin = checkOrigin;
  }
});

Tinytest.add('oauth - redirect origin respects the app root and localhost alias', test => {
  const options = Meteor.absoluteUrl.defaultOptions;
  const rootUrl = options.rootUrl;
  try {
    options.rootUrl = 'http://localhost:3000/app/';
    test.isFalse(OAuth._checkRedirectUrlOrigin('http://LOCALHOST:3000/app/profile'));
    test.isFalse(OAuth._checkRedirectUrlOrigin('http://127.0.0.1:3000/app/profile'));
    test.isTrue(OAuth._checkRedirectUrlOrigin('http://localhost:3000/profile'));
    test.isTrue(OAuth._checkRedirectUrlOrigin('https://other.example/app/profile'));
    test.isTrue(OAuth._checkRedirectUrlOrigin(''));
  } finally {
    options.rootUrl = rootUrl;
  }
});

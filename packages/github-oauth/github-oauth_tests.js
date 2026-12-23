Tinytest.addAsync(
  'github-oauth - run service oauth with mocked flow as expected',
  async function (test) {
    const oauthMock = mockBehaviours(OAuth, {
      _fetch: () => Promise.resolve({ ok: true, json: () => ([{ access_token: 'testToken', email: { primary: 'email' } }])}),
    });

    const service = 'github';
    const serviceMockConfig = { service };
    const mockConfig = { clientId: "test", secret: "test", loginStyle: "popup" };
    if (Meteor.isServer) {
      await ServiceConfiguration.configurations.upsertAsync(serviceMockConfig, { $set: mockConfig });
      const result = await OAuthTest.registeredServices[service].handleOauthRequest({});
      test.isTrue(!!result?.serviceData, 'should return mocked result');
      test.equal(
        oauthMock.mockedRuns.map(({ name }) => name),
        ['_redirectUri','_fetch','_fetch','_fetch','sealSecret'],
        'should run mock oauth behaviors',
      );
    } else if (Meteor.isClient) {
      ServiceConfiguration.configurations.insert({ ...serviceMockConfig, ...mockConfig });
      Github.requestCredential({});
      test.equal(
        oauthMock.mockedRuns.map(({ name }) => name),
        ['_loginStyle', '_redirectUri', '_stateParam', 'launchLogin'],
        'should run mock oauth behaviors',
      );
    }

    oauthMock.stop();

    return Promise.resolve();
  },
);

//server side tests
if (Meteor.isServer) {
  const runGithubLogin = async ({ identity, emailsResponse }) => {
    const oauthMock = mockBehaviours(OAuth, {
      _fetch: (url) => {
        if (url.startsWith('https://github.com/login/oauth/access_token')) {
          return Promise.resolve({ ok: true, json: () => ({ access_token: 'testToken' }) });
        }
        if (url === 'https://api.github.com/user') {
          return Promise.resolve({ ok: true, json: () => identity });
        }
        if (url === 'https://api.github.com/user/emails') {
          return Promise.resolve(emailsResponse);
        }
        return Promise.reject(new Error(`Unexpected fetch to ${url}`));
      },
    });

    try {
      await ServiceConfiguration.configurations.upsertAsync(
        { service: 'github' },
        { $set: { clientId: 'test', secret: 'test', loginStyle: 'popup' } },
      );
      return await OAuthTest.registeredServices.github.handleOauthRequest({});
    } finally {
      oauthMock.stop();
    }
  };

  const missingScopeResponse = {
    ok: false,
    status: 404,
    json: () => ({ message: 'Not Found' }),
  };

  Tinytest.addAsync(
    'github-oauth - login succeeds when /user/emails is unavailable',
    async function (test) {
      const { serviceData } = await runGithubLogin({
        identity: { id: 1, login: 'octocat', name: 'Octo', email: null },
        emailsResponse: missingScopeResponse,
      });
      test.equal(serviceData.emails, []);
      test.equal(serviceData.email, '');
      test.equal(serviceData.id, 1);
      test.equal(serviceData.username, 'octocat');
    },
  );

  Tinytest.addAsync(
    'github-oauth - login falls back to the public profile email when /user/emails is unavailable',
    async function (test) {
      const { serviceData } = await runGithubLogin({
        identity: { id: 1, login: 'octocat', name: 'Octo', email: 'public@example.com' },
        emailsResponse: missingScopeResponse,
      });
      test.equal(serviceData.emails, []);
      test.equal(serviceData.email, 'public@example.com');
    },
  );

  Tinytest.addAsync(
    'github-oauth - login succeeds when /user/emails returns a non-array body',
    async function (test) {
      const { serviceData } = await runGithubLogin({
        identity: { id: 1, login: 'octocat', name: 'Octo', email: null },
        emailsResponse: { ok: true, json: () => ({ message: 'unexpected' }) },
      });
      test.equal(serviceData.emails, []);
    },
  );

  Tinytest.addAsync(
    'github-oauth - login uses the primary email from /user/emails',
    async function (test) {
      const emails = [
        { email: 'a@example.com', primary: false },
        { email: 'b@example.com', primary: true },
      ];
      const { serviceData } = await runGithubLogin({
        identity: { id: 1, login: 'octocat', name: 'Octo', email: null },
        emailsResponse: { ok: true, json: () => emails },
      });
      test.equal(serviceData.email, 'b@example.com');
      test.equal(serviceData.emails, emails);
    },
  );
}

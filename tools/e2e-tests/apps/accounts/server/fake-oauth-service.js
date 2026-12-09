import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
import { OAuth } from 'meteor/oauth';
import { ServiceConfiguration } from 'meteor/service-configuration';
import { Random } from 'meteor/random';

Accounts.oauth.registerService('fake');

const PROVIDER_SERVICES = [
  'fake',
  'facebook',
  'github',
  'google',
  'meetup',
  'meteor-developer',
  'twitter',
  'weibo',
];

Meteor.startup(async () => {
  for (const service of PROVIDER_SERVICES) {
    await ServiceConfiguration.configurations.upsertAsync(
      { service },
      {
        $set: {
          service,
          clientId: `fake-${service}-client`,
          secret: `fake-${service}-secret`,
          loginStyle: 'popup',
        },
      },
    );
  }
});

export async function primeFakeOAuthCredential({ identity, email, profile }) {
  return primeOAuthCredential({
    serviceName: 'fake',
    serviceData: {
      id: identity,
      email,
      ...(profile ? { profile } : {}),
    },
    options: { profile: profile || { name: identity } },
  });
}

export async function primeOAuthCredential({ serviceName, serviceData, options }) {
  const credentialToken = Random.id();
  const credentialSecret = Random.secret();

  await OAuth._storePendingCredential(
    credentialToken,
    {
      serviceName,
      serviceData,
      options: options || {},
    },
    credentialSecret,
  );

  return { credentialToken, credentialSecret };
}

// Exercise the GitHub adapter with the ordinary Meteor callback and account
// lookup. Only the provider's outbound HTTP responses are simulated.
const originalFetch = OAuth._fetch;
OAuth._fetch = async function (url, method, options) {
  const request = new URL(url);
  if (request.origin === 'https://github.com' &&
      request.pathname === '/login/oauth/access_token') {
    const valid = method === 'POST' &&
      request.searchParams.get('code') === 'test-authorization-code' &&
      request.searchParams.get('client_secret') === 'fake-github-secret';
    return Response.json(valid
      ? { access_token: 'test-github-access-token' }
      : { error: 'bad_verification_code' });
  }
  if (request.origin === 'https://api.github.com') {
    if (options.headers.Authorization !== 'token test-github-access-token') {
      throw new Error('Missing fixture access token');
    }
    if (request.pathname === '/user') {
      return Response.json({ id: 901, login: 'oauth-fixture' });
    }
    if (request.pathname === '/user/emails') return Response.json([]);
    throw new Error('Unexpected GitHub API path');
  }
  return originalFetch.call(this, url, method, options);
};

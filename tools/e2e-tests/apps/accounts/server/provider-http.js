import { OAuth } from 'meteor/oauth';
import { Random } from 'meteor/random';
import { createHmac } from 'node:crypto';

// All traffic through the adapters' HTTP transport stays inside this fixture.
// An unrecognized provider request fails the test instead of going online.
const exchanges = new Map([
  ['GET graph.facebook.com/v22.0/oauth/access_token', 'facebook'],
  ['POST github.com/login/oauth/access_token', 'github'],
  ['POST accounts.google.com/o/oauth2/token', 'google'],
  ['POST secure.meetup.com/oauth2/access', 'meetup'],
  ['POST www.meteor.com/oauth2/token', 'meteor-developer'],
  ['POST api.weibo.com/oauth2/access_token', 'weibo'],
]);

function requireValue(condition) {
  if (!condition) throw new Error('Invalid simulated provider request');
}

function oauth1Header(options, name) {
  const match = options.headers.Authorization.match(new RegExp(name + '="([^"]*)"'));
  return match && decodeURIComponent(match[1]);
}

export const twitterCallbacks = new Map();

OAuth._fetch = async (target, method, options) => {
  const url = new URL(target);
  const endpoint = method + ' ' + url.host + url.pathname;
  const params = new URLSearchParams(url.search);
  for (const [k, v] of new URLSearchParams(options.body || options.queryParams)) params.set(k, v);
  const service = exchanges.get(endpoint);
  if (service) {
    requireValue(params.get('client_id') === 'fake-' + service + '-client');
    requireValue(params.get('client_secret') === 'fake-' + service + '-secret');
    requireValue(new URL(params.get('redirect_uri')).pathname === '/_oauth/' + service);
    if (params.get('code') !== 'approved') return Response.json({ error: 'invalid_grant' });
    return Response.json({
      access_token: service + '-access', expires_in: 3600, refresh_token: service + '-refresh', uid: '12345',
    });
  }

  switch (endpoint) {
    case 'GET graph.facebook.com/v22.0/me':
      requireValue(params.get('appsecret_proof') === createHmac('sha256', 'fake-facebook-secret')
        .update('facebook-access').digest('hex'));
      return Response.json({ id: 'fb-1', first_name: 'Ada' });
    case 'GET api.github.com/user':
      requireValue(options.headers.Authorization === 'token github-access');
      return Response.json({ id: 901, login: 'octocat' });
    case 'GET api.github.com/user/emails':
      return Response.json([{ email: 'primary@example.test', primary: true }]);
    case 'GET www.googleapis.com/oauth2/v1/tokeninfo':
      requireValue(params.get('access_token') === 'google-access');
      return Response.json({ scope: 'email profile', audience: 'fake-google-client' });
    case 'GET www.googleapis.com/oauth2/v1/userinfo':
      requireValue(params.get('access_token') === 'google-access');
      return Response.json({ id: 'google-1', verified_email: true });
    case 'POST api.meetup.com/2/members':
      requireValue(params.get('member_id') === 'self' && params.get('access_token') === 'meetup-access');
      return Response.json({ results: [{ id: 42, city: 'Valencia' }] });
    case 'GET www.meteor.com/api/v1/identity':
      requireValue(options.headers.Authorization === 'Bearer meteor-developer-access');
      return Response.json({ id: 'developer-1', username: 'developer' });
    case 'GET api.weibo.com/2/users/show.json':
      requireValue(params.get('uid') === '12345' && params.get('access_token') === 'weibo-access');
      return Response.json({ screen_name: 'weibo-user' });
    case 'POST api.twitter.com/oauth/request_token': {
      requireValue(oauth1Header(options, 'oauth_consumer_key') === 'fake-twitter-client');
      const token = Random.id();
      twitterCallbacks.set(token, oauth1Header(options, 'oauth_callback'));
      return new Response(new URLSearchParams({
        oauth_callback_confirmed: 'true', oauth_token: token, oauth_token_secret: 'request-secret',
      }));
    }
    case 'POST api.twitter.com/oauth/access_token':
      if (oauth1Header(options, 'oauth_verifier') !== 'approved') return new Response('rejected');
      return new Response(new URLSearchParams({ oauth_token: 'twitter-access', oauth_token_secret: 'access-secret' }));
    case 'GET api.twitter.com/1.1/account/verify_credentials.json':
      requireValue(oauth1Header(options, 'oauth_token') === 'twitter-access');
      return Response.json({ id_str: 'twitter-1', screen_name: 'bird' });
    default:
      throw new Error('Unexpected simulated provider endpoint: ' + endpoint);
  }
};

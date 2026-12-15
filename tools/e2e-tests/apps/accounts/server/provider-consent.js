import { Meteor } from 'meteor/meteor';
import { OAuth } from 'meteor/oauth';
import { WebApp } from 'meteor/webapp';
import { providers } from '../imports/oauth-providers';
import { twitterCallbacks } from './provider-http';

// Twitter starts at Meteor's request-token endpoint before the provider page.
const authenticateUrl = OAuth._queryParamsWithAuthTokenUrl;
OAuth._queryParamsWithAuthTokenUrl = (...args) => {
  const target = authenticateUrl(...args);
  const local = new URL(Meteor.absoluteUrl('test-provider'));
  local.searchParams.set('target', target);
  return local.href;
};

WebApp.handlers.get('/test-provider', (req, res) => {
  try {
    const target = new URL(req.query.target);
    const provider = providers.find(p => p.authorize === target.origin + target.pathname);
    if (!provider) return res.sendStatus(400);
    const params = target.searchParams;
    const token = params.get('oauth_token');
    const twitter = provider.service === 'twitter';
    const callback = new URL(twitter ? twitterCallbacks.get(token) : params.get('redirect_uri'));
    if (twitter) twitterCallbacks.delete(token);
    const expected = new URL(Meteor.absoluteUrl('_oauth/' + provider.service));
    if (provider.service === 'weibo' && expected.hostname === 'localhost') expected.hostname = '127.0.0.1';
    if (callback.origin !== expected.origin || callback.pathname !== expected.pathname) return res.sendStatus(400);
    if (!twitter) {
      if (params.get('client_id') !== 'fake-' + provider.service + '-client' || !params.get('state')) {
        return res.sendStatus(400);
      }
      callback.searchParams.set('state', params.get('state'));
    }
    function link(label, key, value) {
      const url = new URL(callback);
      if (twitter && key === 'oauth_verifier') url.searchParams.set('oauth_token', token);
      url.searchParams.set(key, value);
      return `<a href="${url.href.replace(/&/g, '&amp;')}">${label}</a>`;
    }
    const code = twitter ? 'oauth_verifier' : 'code';
    res.type('html').send([
      '<h1>' + provider.service + '</h1>',
      link('Approve', code, 'approved'),
      link('Deny', twitter ? 'denied' : 'error', twitter ? token : 'access_denied'),
      link('Expired code', code, 'expired'),
    ].join(' '));
  } catch {
    res.sendStatus(400);
  }
});

Meteor.methods({
  async '_e2e.oauthIdentity'(service) {
    if (!this.userId || !providers.some(p => p.service === service)) throw new Meteor.Error(403);
    const user = await Meteor.users.findOneAsync(this.userId, { fields: { ['services.' + service + '.id']: 1 } });
    return user.services[service].id;
  },
});

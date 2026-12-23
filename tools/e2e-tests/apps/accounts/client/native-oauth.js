import { Meteor } from 'meteor/meteor';
import { Tracker } from 'meteor/tracker';
import { ServiceConfiguration } from 'meteor/service-configuration';
import { OAuth } from 'meteor/oauth';
import { providers } from '../imports/oauth-providers';

if (Meteor.isCordova) {
  const launch = OAuth.launchLogin;
  OAuth.launchLogin = options => {
    if (options.loginService === 'twitter') return launch(options);
    const url = new URL(Meteor.absoluteUrl('test-provider'));
    url.searchParams.set('target', options.loginUrl);
    return launch({ ...options, loginUrl: url.href });
  };

  Meteor.startup(() => {
    const root = document.getElementById('native-oauth');
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.tabIndex = -1;
    function report(message) {
      status.textContent = message;
      status.focus();
    }

    function button(label, action) {
      const el = document.createElement('button');
      el.textContent = label;
      el.onclick = action;
      root.appendChild(el);
      return el;
    }
    root.appendChild(status);
    for (const { service, login } of providers) {
      const signIn = button('Sign in with ' + service, () => {
        status.textContent = '';
        Meteor[login](async error => {
          if (error) {
            report(Meteor.userId() ? 'Unexpected session' : 'Login cancelled');
            return;
          }
          const id = await Meteor.callAsync('_e2e.oauthIdentity', service);
          report('Verified ' + service + ' ' + id);
        });
      });
      Tracker.autorun(() => {
        signIn.hidden = !Meteor.status().connected || !!Meteor.userId() ||
          !ServiceConfiguration.configurations.findOne({ service })?.clientId;
      });
    }
    button('Log out', () => Meteor.logout(error => {
      report(error || Meteor.userId() ? 'Logout failed' : 'Signed out');
    }));
  });
}

const getTokenFromSecret = async ({ selector, secret: secretParam }) => {
  let secret = secretParam;

  if (!secret) {
    const { services: { twoFactorAuthentication } = {} } =
      await Meteor.users.findOneAsync(selector) || {};
    if (!twoFactorAuthentication) {
      throw new Meteor.Error(500, 'twoFactorAuthentication not set.');
    }
    secret = twoFactorAuthentication.secret;
  }
  const { token } = await Accounts._generate2faToken(secret);

  return token;
};

// Login flow tests reuse a connection. The rate-limit tests install their own rule.
Accounts.removeDefaultRateLimit();

Accounts.config({ ambiguousErrorMessages: false });

Meteor.methods({
  async removeAccountsTestUser(username) {
    await Meteor.users.removeAsync({ username });
  },
  async forceEnableUser2fa(selector, secret) {
   await Meteor.users.updateAsync(
      selector,
      {
        $set: {
          'services.twoFactorAuthentication': {
            secret,
            type: 'otp',
          },
        },
      }
    );
    return getTokenFromSecret({ selector, secret });
  },
  getTokenFromSecret,
});

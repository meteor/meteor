// The same contracts drive the browser tests and the native test interface.
export const providers = [
  { service: 'facebook', login: 'loginWithFacebook', authorize: 'https://www.facebook.com/v17.0/dialog/oauth',
    identity: { id: 'fb-1', first_name: 'Ada' } },
  { service: 'github', login: 'loginWithGithub', authorize: 'https://github.com/login/oauth/authorize',
    identity: { id: 901, username: 'octocat', email: 'primary@example.test' } },
  { service: 'google', login: 'loginWithGoogle', authorize: 'https://accounts.google.com/o/oauth2/auth',
    identity: { id: 'google-1', verified_email: true, scope: ['email', 'profile'] } },
  { service: 'meetup', login: 'loginWithMeetup', authorize: 'https://secure.meetup.com/oauth2/authorize',
    identity: { id: 42, city: 'Valencia' } },
  { service: 'meteor-developer', login: 'loginWithMeteorDeveloperAccount', authorize: 'https://www.meteor.com/oauth2/authorize',
    identity: { id: 'developer-1', username: 'developer' } },
  { service: 'twitter', login: 'loginWithTwitter', authorize: 'https://api.twitter.com/oauth/authenticate',
    identity: { id: 'twitter-1', screenName: 'bird' } },
  { service: 'weibo', login: 'loginWithWeibo', authorize: 'https://api.weibo.com/oauth2/authorize',
    identity: { id: '12345', screenName: 'weibo-user' } },
];

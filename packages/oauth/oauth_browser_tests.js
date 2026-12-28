Tinytest.addAsync('oauth - redirect response preserves the return URL and credentials', async test => {
  const { html, redirectUrl } = await Meteor.callAsync('oauthTestRenderRedirect');
  const responseDocument = new DOMParser().parseFromString(html, 'text/html');
  const script = responseDocument.querySelector('script[src]');
  const response = await fetch(script.getAttribute('src'));
  test.isTrue(response.ok);
  const runRedirect = new Function('window', 'document', 'sessionStorage', await response.text());
  const targetWindow = {};
  const storage = {};
  runRedirect(targetWindow, responseDocument, storage);

  test.equal(new URL(targetWindow.location).href, new URL(redirectUrl).href);
  test.equal(storage[OAuth._storageTokenPrefix + 'test-token'], 'test-secret');
});

Tinytest.addAsync('oauth - Cordova popup returns credentials in the URL fragment', async test => {
  const html = await Meteor.callAsync('oauthTestRenderCordovaPopup');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const response = await fetch(doc.querySelector('script[src]').getAttribute('src'));
  test.isTrue(response.ok);
  const runPopup = new Function('window', 'document', 'localStorage', await response.text());
  const popup = { location: new URL(Meteor.absoluteUrl('_oauth/test')) };
  runPopup(popup, doc, {});

  test.equal(JSON.parse(decodeURIComponent(popup.location.hash.slice(1))), {
    credentialToken: 'test-token', credentialSecret: 'test-secret',
  });
});

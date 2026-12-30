// Regression tests for issue #12418.
//
// Login popups must not share a window name. `window.open` re-targets an
// existing window whose name matches, so a constant name breaks OAuth flows
// where the login service is itself a Meteor app opening its own login popup.

Tinytest.add('oauth - each login popup gets a unique window name', test => {
  const names = [];
  const popups = [];
  const originalOpen = window.open;

  window.open = (url, name) => {
    names.push(name);
    const popup = { closed: false, focus() {} };
    popups.push(popup);
    return popup;
  };

  try {
    OAuth.showPopup('about:blank', () => {});
    OAuth.showPopup('about:blank', () => {});
  } finally {
    window.open = originalOpen;
    // Let showPopup's `popup.closed` polling finish so it clears its interval.
    popups.forEach(popup => { popup.closed = true; });
  }

  test.equal(names.length, 2);

  names.forEach(name => {
    test.isTrue(
      typeof name === 'string' && name.length > 0,
      'popup must be opened with a window name'
    );
    // A constant name is what broke nested flows; reserved targets would let
    // the popup replace the app's own window.
    test.notEqual(name, 'Login');
    test.notEqual(name, '_blank');
    test.notEqual(name, '_self');
    test.notEqual(name, '_parent');
    test.notEqual(name, '_top');
  });

  test.notEqual(
    names[0],
    names[1],
    'two login popups must not share a window name, otherwise the second ' +
      'window.open re-targets the first popup instead of opening a new one'
  );
});

Tinytest.addAsync(
  'oauth - popup response survives a cross-origin opener',
  async test => {
    const response = await fetch('/packages/oauth/end_of_popup_response.js');
    test.isTrue(response.ok);
    const source = await response.text();

    const config = {
      credentialToken: 'credential-token',
      credentialSecret: 'credential-secret',
      isCordova: false,
      setCredentialToken: true,
      storagePrefix: 'oauth-test-',
    };
    const completedText = { style: {} };
    const loginCompleted = {};
    const configElement = globalThis.document.createElement('div');
    configElement.textContent = JSON.stringify(config);
    const document = {
      getElementById(id) {
        return {
          config: configElement,
          completedText,
          loginCompleted,
        }[id];
      },
    };
    const opener = {};
    Object.defineProperty(opener, 'Package', {
      get() {
        throw new DOMException('Blocked by cross-origin policy', 'SecurityError');
      },
    });
    let closeCount = 0;
    const window = {
      opener,
      close() {
        closeCount += 1;
      },
    };
    const localStorage = {};

    const runPopupResponse = new Function(
      'window',
      'document',
      'localStorage',
      source
    );
    runPopupResponse(window, document, localStorage);

    test.equal(
      localStorage['oauth-test-credential-token'],
      'credential-secret'
    );
    test.equal(completedText.style.display, 'block');
    test.equal(typeof loginCompleted.onclick, 'function');
    test.equal(closeCount, 1);
  }
);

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

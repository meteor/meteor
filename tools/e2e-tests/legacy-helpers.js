export const legacyUserAgent = 'Mozilla/5.0 (Windows NT 6.1; Trident/7.0; rv:11.0) like Gecko';

export async function assertBrowserEntrypoints(url, { isTest = false } = {}) {
  // A legacy user agent exercises Meteor's program selection in Chromium.
  // The separate ES5 parse check validates the fixture's emitted syntax.
  for (const { options, message, isModern } of [
    { options: {}, message: 'architecture-modern-entry', isModern: true },
    {
      options: {
        userAgent: legacyUserAgent,
      },
      message: 'architecture-legacy-entry / missing',
      isModern: false,
    },
  ]) {
    const testPage = await browser.newPage(options);
    const browserErrors = [];
    testPage.on('pageerror', error => browserErrors.push(error.message));
    testPage.on('response', response => {
      if (response.status() >= 400 && /\.(?:js|css|svg)(?:\?|$)/.test(response.url())) {
        browserErrors.push(`${response.status()} ${response.url()}`);
      }
    });
    try {
      await testPage.goto(url);
      // The full-app driver can reload the page while starting the tests.
      // Read the entry and its style together from the completed document.
      if (isTest) await testPage.waitForFunction(() => window.testsDone);
      const entry = testPage.locator('#architecture-entry[data-rspack]');
      try {
        await entry.waitFor();
      } catch (error) {
        throw new Error(`${isModern ? 'Modern' : 'Legacy'} entry failed: ${browserErrors.join('; ')}\n${error.message}`);
      }
      const state = await entry.evaluate(element => ({
        message: element.textContent,
        loader: element.getAttribute('data-rspack'),
        modern: Meteor.isModern,
        color: getComputedStyle(element).color,
        failures: window.testFailures,
        legacyTest: document.documentElement.getAttribute('data-legacy-test'),
      }));
      expect(state.message).toBe(message);
      expect(state.loader).toBe(
        isModern ? 'client' : 'RSPACK LOADER / web.browser.legacy'
      );
      expect(state.modern).toBe(isModern);
      if (isModern) {
        expect(state.color).not.toBe('rgb(12, 34, 56)');
      } else {
        expect(state.color).toBe('rgb(12, 34, 56)');
        await testPage.waitForFunction(() => document.getElementById('legacy-badge')?.naturalWidth > 0);
      }
      if (isTest) {
        expect(state.failures).toBe(0);
        if (!isModern) {
          expect(state.legacyTest).toBe('passed');
        }
      }
      expect(browserErrors).toEqual([]);
    } finally {
      await testPage.close();
    }
  }
}

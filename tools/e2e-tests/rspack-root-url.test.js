import { testMeteorRspackBundler } from './test-helpers';

const PORT = 3160;
const PATH_PREFIX = '/live/';
const ROOT_URL = `http://localhost:${PORT}${PATH_PREFIX}`;

describe('Regressions / Rspack ROOT_URL path prefix /', () => {
  describe('Meteor+Rspack Bundler /', testMeteorRspackBundler({
    appName: 'react',
    forceLocalRspack: true,
    port: PORT,
    devServerPort: 18660,
    urlPathPrefix: PATH_PREFIX,
    configFile: 'rspack.config.cjs',
    buildDir: '_build',
    filePaths: {
      client: 'client/main.jsx',
      server: 'server/main.js',
      test: 'tests/main.js',
    },
    env: {
      ROOT_URL,
      meteorRunProduction: { RSPACK_E2E_CUSTOM_PUBLIC_PATH: '1' },
      meteorBuild: { NODE_ENV: 'development' },
    },
    runBuiltBundle: true,
    verbose: false,
    customAssertions: {
      afterRun: async (context) => {
        await assertPrefixedRuntime(context);
        await page.evaluate(() => {
          window.__rspackE2eHmrState = 'preserved across client edit';
        });
      },
      afterRunRebuildClient: async () => {
        // The shared helper has already observed the edited client executing.
        // A full reload would lose this state, even with client logging muted.
        expect(await page.evaluate(() => window.__rspackE2eHmrState))
          .toBe('preserved across client edit');
      },
      afterRunProduction: async () => {
        await assertLazyChunkPath('/shared-assets/build-chunks/');
      },
      afterRunBuiltApp: async () => {
        await assertLazyChunkPath(`${PATH_PREFIX}build-chunks/`);
      },
    },
  }));
});

async function assertLazyChunkPath(expectedPath) {
  await page.waitForFunction(
    () => window.__rspackE2eLazyValue === 'rspack-dynamic-chunk-loaded',
    undefined,
    { timeout: 30_000 }
  );
  const chunkPaths = await page.evaluate(() =>
    performance.getEntriesByType('resource')
      .filter(entry => entry.initiatorType === 'script')
      .map(entry => new URL(entry.name).pathname)
      .filter(pathname => pathname.includes('/build-chunks/'))
  );
  expect(chunkPaths.length).toBeGreaterThan(0);
  expect(chunkPaths.every(pathname => pathname.startsWith(expectedPath))).toBe(true);
}

async function assertPrefixedRuntime({ port, webSocketUrls, browserMessages }) {
  await page.waitForFunction(
    () => window.__rspackE2eLazyValue === 'rspack-dynamic-chunk-loaded'
  );

  const isProduction = await page.evaluate(() => Meteor.isProduction);
  if (!isProduction) {
    const clientBundle = await page.evaluate(async () => {
      const response = await fetch('/live/__rspack__/client-rspack.js');
      return response.text();
    });
    expect(clientBundle).toContain('pathname=%2Flive%2Fws');
    const socketMessages = browserMessages.filter(message =>
      /rspack|webpack-dev-server|websocket/i.test(message)
    );
    const expectedWebSocketUrl = `ws://localhost:${port}/live/ws`;
    if (!webSocketUrls.includes(expectedWebSocketUrl)) {
      throw new Error(
        `Missing ${expectedWebSocketUrl}. Sockets: ${JSON.stringify(webSocketUrls)}. ` +
        `Socket messages: ${JSON.stringify(socketMessages)}`
      );
    }
    expect(browserMessages).not.toEqual(expect.arrayContaining([
      expect.stringMatching(/rspack.*(?:error|disconnect)/i),
    ]));
  }

  const urls = await page.evaluate(() => ({
    scripts: Array.from(document.scripts, script => script.src),
    styles: Array.from(
      document.querySelectorAll('link[rel="stylesheet"]'),
      link => link.href
    ),
    images: Array.from(document.images, image => image.src),
  }));
  const rspackUrls = [...urls.scripts, ...urls.styles, ...urls.images]
    .filter(url => /(?:__rspack__|build-chunks|build-assets)/.test(url));
  expect(rspackUrls.length).toBeGreaterThan(0);
  expect(rspackUrls.every(url => new URL(url).pathname.startsWith('/live/')))
    .toBe(true);

  if (!isProduction) {
    for (const pathname of [
      '/build-chunks/main.css?cache=1',
      '/build-assets/missing.svg?cache=1',
      '/main.fake.hot-update.js?cache=1',
    ]) {
      const response = await fetch(`http://localhost:${port}${pathname}`, {
        redirect: 'manual',
      });
      expect(response.status).toBe(307);
      expect(response.headers.get('location')).toMatch(
        /^\/live\/__rspack__\/.+\?cache=1$/
      );
    }

  }
}

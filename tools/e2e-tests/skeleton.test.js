/**
 * This file contains tests for different Meteor skeletons.
 * It uses the testMeteorSkeleton function to test the creation, running, testing, and building
 * of different Meteor skeletons (apollo, react, etc.).
 */

import {
  assertConsoleEval,
  assertRspackWorkspaceInstall,
  assertServiceWorkerFile,
  assertStyles,
} from './assertions';
import {
  appendFileContent,
  cleanupTempDir,
  createMeteorApp,
  killMeteorProcess,
  killProcessByPort,
  resetPlaywrightPage,
  runMeteorApp,
  wait,
  waitForMeteorOutput,
} from './helpers';
import { linkLocalRspack, testMeteorSkeleton } from './test-helpers';
import fs from 'fs-extra';
import path from 'path';
import waitOn from 'wait-on';

async function assertTsgoClientHmr({ tempDir, meteorProcess, result }) {
  const componentPath = path.join(tempDir, 'imports/ui/Hello.tsx');
  const serverPath = path.join(tempDir, 'server/main.ts');
  const componentSource = await fs.readFile(componentPath, 'utf8');
  const serverSource = await fs.readFile(serverPath, 'utf8');
  const serverPid = () => page.evaluate(() => Meteor.callAsync('e2e.serverPid'));
  const countText = "You've pressed the button 2 times.";

  try {
    await page.getByRole('button', { name: 'Click Me', exact: true }).click();
    await page.getByRole('button', { name: 'Click Me', exact: true }).click();
    await page.getByText(countText, { exact: true }).waitFor();
    const documentBefore = await page.evaluate(() => performance.timeOrigin);
    const pidBefore = await serverPid();
    const clientEditStart = result.outputLines.length;

    // The native checker also watches this client component in the server
    // compilation. Rechecking it must preserve the running app and React state.
    await fs.writeFile(
      componentPath,
      componentSource.replace('Click Me', 'Click Me (updated)'),
    );
    await page.getByRole('button', { name: 'Click Me (updated)', exact: true }).waitFor();
    await waitForMeteorOutput(
      result.outputLines,
      /Compiled Rspack server app no errors found/,
      { meteorProcess, startIndex: clientEditStart },
    );
    // Allow a delayed Meteor restart/reload to arrive after Rspack finishes.
    await wait(2_000);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentBefore);
    expect(await page.getByText(countText, { exact: true }).count()).toBe(1);
    expect(await serverPid()).toBe(pidBefore);
    expect(result.outputLines.slice(clientEditStart).join('\n')).not.toContain(
      'Server modified -- restarting',
    );

    // A real server output change must still be applied by restarting.
    const serverEditStart = result.outputLines.length;
    await fs.appendFile(serverPath, '\nconsole.log("e2e: native checker server edit applied");\n');
    await waitForMeteorOutput(
      result.outputLines,
      'e2e: native checker server edit applied',
      { meteorProcess, startIndex: serverEditStart },
    );
    // Server startup output can arrive while the browser is reloading. Wait
    // for its DDP connection to reach the new process before checking the PID.
    await assertConsoleEval(`
      (async () => {
        if (!globalThis.Meteor?.status().connected) return false;
        const pid = await Meteor.callAsync('e2e.serverPid');
        return Number.isInteger(pid) && pid !== ${pidBefore};
      })()
    `, true, { timeout: 30_000 });
    expect(result.outputLines.slice(serverEditStart).filter(line =>
      line.includes('Server modified -- restarting')
    )).toHaveLength(1);
  } finally {
    await fs.writeFile(componentPath, componentSource);
    await fs.writeFile(serverPath, serverSource);
  }
}

async function assertTsgoTypeChecker({ tempDir, meteorProcess, result }) {
  const probePath = path.join(tempDir, 'imports/ts-checker-e2e-probe.ts');

  try {
    const errorOutputStart = result.outputLines.length;
    await fs.outputFile(
      probePath,
      'export const tsCheckerProbe: string = 123;\n',
    );
    await waitForMeteorOutput(result.outputLines, /TS2322/, {
      meteorProcess,
      startIndex: errorOutputStart,
    });
  } finally {
    await fs.remove(probePath);
  }
}

// ostrio:flow-router-extra deprecates `FlowRouter.notFound`; the skeleton registers a
// wildcard route instead. An unknown path must still render the 404 page, and booting
// must not print a deprecation notice in the browser console. The notice is matched on
// its text whatever the console channel: 3.15 emits it through `Meteor.deprecate`
// (console.warn), older releases through `Meteor._debug` (console.log).
async function assertWildcardNotFoundRoute(port) {
  const messages = [];
  const onConsole = (msg) => messages.push(msg.text());
  page.on('console', onConsole);
  try {
    await page.goto(`http://localhost:${port}/e2e-missing-route`);
    await page.waitForSelector('#not-found h1');
    expect(messages.filter((text) => /deprecated/i.test(text))).toEqual([]);
    console.log('✅ Wildcard 404 route rendered without deprecation notices');
  } finally {
    page.removeListener('console', onConsole);
    // Leave the page on the home route for the client HMR step that follows.
    await page.goto(`http://localhost:${port}`);
  }
}

// The pwa skeleton registers `/sw.js?dev=1` in development (installable, but
// the bundle is never cached so hot code push keeps working) and `/sw.js` in
// production (offline caching of the app shell and static assets).
async function assertPwaInstallable({ port, swPath, prefix = '' }) {
  const origin = `http://localhost:${port}`;
  const swUrl = `${origin}${swPath}`;

  // The manifest link is what makes the browser offer installation. The <h1> is
  // static markup, so wait for the app to boot: under a prefix the link is
  // rewritten in Meteor.startup.
  const manifestHref = `${prefix}/manifest.webmanifest`;
  await page.waitForFunction(
    (href) => document.querySelector('link[rel="manifest"]')?.getAttribute('href') === href,
    manifestHref,
    { timeout: 15_000 },
  );
  const manifest = await page.request.get(`${origin}${manifestHref}`);
  expect(manifest.ok()).toBe(true);
  expect((await manifest.json()).name).toContain('pwa');

  await assertServiceWorkerFile(port, { swPath });

  // The skeleton's own registration (Meteor.startup) must activate, take
  // control of the page (`clients.claim()`) and keep it across a reload.
  const isControlledBy = (url) => navigator.serviceWorker.controller?.scriptURL === url;
  await page.waitForFunction(isControlledBy, swUrl, { timeout: 15_000 });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(isControlledBy, swUrl, { timeout: 15_000 });
  console.log(`✅ Service worker controlling the page (${swUrl})`);
}

// Regression guard for the worker's final fallback, which must consult PRECACHE
// only: a page cached by a navigation (RUNTIME.pages) must never answer a later
// same-URL data fetch, as a bucket-spanning `caches.match()` would. The route,
// appended to the app's server entry, serves the app shell to navigations and
// JSON to everything else.
const NEGOTIATED_PATH = '/e2e-negotiated';
const NEGOTIATED_ROUTE = `
import { WebApp } from 'meteor/webapp';

WebApp.handlers.get('${NEGOTIATED_PATH}', (req, res, next) => {
  if ((req.headers.accept || '').includes('text/html')) return next();
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ negotiated: 'json' }));
});
`;

async function assertPwaDataFetchBypassesPageCache({ port, prefix = '' }) {
  const origin = `http://localhost:${port}`;
  const url = `${prefix}${NEGOTIATED_PATH}`;
  // Navigate first: networkFirst stores the HTML in the pages bucket without
  // awaiting the put, so wait for the entry before fetching. (Not
  // `waitForFunction`: it settles on the first value of an async predicate.)
  await page.goto(`${origin}${url}`, { waitUntil: 'load' });
  await page.evaluate(async (u) => {
    const deadline = Date.now() + 15_000;
    while (!(await caches.match(u))) {
      if (Date.now() > deadline) throw new Error(`${u} never reached the pages cache`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }, url);
  const body = await page.evaluate((u) => fetch(u).then((r) => r.text()), url);
  expect(JSON.parse(body)).toEqual({ negotiated: 'json' });
  console.log('✅ Data fetch reached the network, not the navigation-cached page');
  // Leave the page on the app root for the offline reload below.
  await page.goto(`${origin}${prefix}/`, { waitUntil: 'load' });
  await page.waitForSelector('h1');
}

// Production only: once the app shell has been served through the worker, it
// must load again with the server gone. Killing the server is what takes the
// worker's own fetches offline — Playwright's `setOffline` only reaches the page.
async function assertPwaLoadsOffline({ port, meteorProcess }) {
  await killMeteorProcess(meteorProcess);
  await killProcessByPort(port);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('h1');
  expect(await page.textContent('h1')).toBe('Welcome to Meteor!');
  console.log('✅ App shell served from the service worker cache with the server down');
}

// Server-side view of the links collection for the offline-data scenario: what
// the page shows may come from the device copy, this tells what reached the
// database. Playwright's request context bypasses the page's service worker.
const LINKS_PATH = '/e2e-links';
const LINKS_ROUTE = `
import { WebApp } from 'meteor/webapp';
import { Links } from '/imports/api/links/links.js';

WebApp.handlers.get('${LINKS_PATH}', async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(await Links.find({}, { sort: { createdAt: 1 } }).fetchAsync()));
});
WebApp.handlers.delete('${LINKS_PATH}', async (req, res) => {
  await Links.removeAsync({});
  res.end();
});
`;

async function assertReact19Dependencies({ tempDir }, includeTypes = false) {
  const packageJsonPath = path.join(tempDir, 'package.json');
  const packageJson = JSON.parse(
    await fs.promises.readFile(packageJsonPath, 'utf8')
  );

  expect(packageJson.dependencies.react).toBe('^19.2.0');
  expect(packageJson.dependencies['react-dom']).toBe('^19.2.0');

  if (includeTypes) {
    expect(packageJson.devDependencies['@types/react']).toBe('^19.2.0');
    expect(packageJson.devDependencies['@types/react-dom']).toBe('^19.2.0');
  }
}

async function assertPnpmBrowser() {
  const statusText = await page.$eval(
    '#workspace-status',
    (element) => element.textContent
  );
  expect(statusText).toContain('@example/ui');
  expect(statusText).toContain('client package compiled by Rspack');

  const accentText = await page.$eval(
    '#accent-color',
    (element) => element.textContent
  );
  expect(accentText).toContain('#40E0D0');
}

async function assertPnpmRuntime({ result }) {
  expect(
    result.outputLines.some(line =>
      /Rspack: npm dependencies need attention/.test(line)
    )
  ).toBe(false);
  await waitForMeteorOutput(
    result.outputLines,
    /domain:server:pnpm workspace package loaded on the server/,
  );
  await waitForMeteorOutput(result.outputLines, /@example\/server:compiled/);
  await waitForMeteorOutput(result.outputLines, /domain:server:accent #40E0D0/);
  await assertPnpmBrowser();
}

async function assertPnpmAutoInstall({ tempDir, appDir, packageJsonPath }) {
  const packageJson = await fs.readJson(packageJsonPath);
  const expectedRsdoctorVersion =
    packageJson.devDependencies['@rsdoctor/rspack-plugin'];

  packageJson.devDependencies['@rsdoctor/rspack-plugin'] = '^1.0.0';
  await fs.writeJson(packageJsonPath, packageJson, { spaces: 2 });

  let meteorProcess;
  try {
    const result = await runMeteorApp(appDir, 3222, {
      waitForOutput: '=> App running at',
    });
    meteorProcess = result.meteorProcess;

    await waitForMeteorOutput(
      result.outputLines,
      /Rspack dependencies are up to date/,
      { meteorProcess },
    );

    const updatedPackageJson = await fs.readJson(packageJsonPath);
    expect(
      updatedPackageJson.devDependencies['@rsdoctor/rspack-plugin']
    ).toContain(expectedRsdoctorVersion.replace(/^\^/, ''));
    await assertRspackWorkspaceInstall({
      workspaceRoot: tempDir,
      appDir,
      packageManager: 'pnpm',
    });
  } finally {
    await killMeteorProcess(meteorProcess);
    await killProcessByPort([3222, 18080]);

    const restoredPackageJson = await fs.readJson(packageJsonPath);
    delete restoredPackageJson.meteor.autoInstallDeps;
    await fs.writeJson(packageJsonPath, restoredPackageJson, { spaces: 2 });
  }
}

describe('Meteor Skeletons /', () => {
  describe(
    'Angular Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'angular',
      port: 3213,
      filePaths: {
        client: 'client/main.ts',
        server: 'server/main.ts',
        test: 'tests/main.ts',
      },
    }),
  );

  describe(
    'Apollo Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'apollo',
      port: 3201,
      filePaths: {
        client: 'client/main.jsx',
        server: 'server/main.js',
        test: 'tests/main.js',
      },
      customAssertions: {
        afterCreate: assertReact19Dependencies,
      },
    }),
  );

  describe(
    'Babel Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'babel',
      port: 3212,
      filePaths: {
        client: 'client/main.jsx',
        server: 'server/main.js',
        test: 'tests/main.js',
      },
      customAssertions: {
        afterCreate: assertReact19Dependencies,
      },
    }),
  );

  describe(
    "Other / Bare Skeleton /",
    testMeteorSkeleton({
      skeletonName: "bare",
      port: 3219,
      checkAppTitle: false,
      checkBodyStyles: false,
      skipTestClient: true,
      skipBuildCacheCheck: true,
    })
  );

  describe(
    'Blaze Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'blaze',
      port: 3202,
      filePaths: {
        client: 'client/main.js',
        server: 'server/main.js',
        test: 'tests/main.js',
      },
    }),
  );

  // A path-prefixed ROOT_URL (https://example.com/app) serves everything under
  // the prefix, so the boilerplate has to inject every script with it, the
  // Rspack dev client script included (#14716). The counter helper lives in
  // client/main.js: "0 times" only renders if the app's client code ran.
  describe('Blaze Skeleton / path prefix /', () => {
    const port = 3216;
    const prefix = '/app';
    const url = `http://localhost:${port}${prefix}/`;
    let tempDir;
    let meteorProcess;

    async function runUnderPrefix(commandOptions = []) {
      ({ meteorProcess } = await runMeteorApp(tempDir, port, {
        waitForOutput: '=> App running at',
        commandOptions,
        env: { ROOT_URL: `http://localhost:${port}${prefix}` },
        // The helper's readiness probe hits `/`, a 404 under a prefix.
        skipWaitOn: true,
      }));
      await waitOn({
        resources: [`http-get://localhost:${port}${prefix}/`],
        timeout: process.env.CI ? 300_000 : 90_000,
      });
    }

    async function assertClientCodeRuns() {
      await page.waitForSelector('h1');
      await page.waitForFunction(
        () => document.querySelector('p')?.textContent.includes('pressed the button 0 times'),
        null,
        { timeout: 15_000 },
      );
      console.log(`✅ Client code running under the prefix (${url})`);
    }

    beforeAll(async () => {
      const result = await createMeteorApp('blaze', 'blaze');
      tempDir = result.tempDir;
      await result.meteorProcess;
      await linkLocalRspack(tempDir);
    }, 360_000);

    afterAll(async () => {
      await cleanupTempDir(tempDir);
    });

    beforeEach(async () => {
      await killProcessByPort(port);
    });

    afterEach(async () => {
      await resetPlaywrightPage();
      await killMeteorProcess(meteorProcess);
      meteorProcess = null;
    });

    test('"meteor run" / injects the Rspack dev script under the prefix', async () => {
      await runUnderPrefix();
      await page.goto(url);
      const src = await page.$eval('script[src*="__rspack__"]', (s) => s.getAttribute('src'));
      expect(src.startsWith(`${prefix}/__rspack__/`)).toBe(true);
      await assertClientCodeRuns();
    });

    test('"meteor run --production" / serves the app under the prefix', async () => {
      await runUnderPrefix(['--production']);
      await page.goto(url);
      await assertClientCodeRuns();
    });
  });

  describe(
    'ChakraUI Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'chakra-ui',
      port: 3203,
      filePaths: {
        client: 'client/main.jsx',
        server: 'server/main.js',
        test: 'tests/main.js',
      },
      checkBodyStyles: false,
      customAssertions: {
        afterCreate: assertReact19Dependencies,
      },
    }),
  );

  describe(
    'Coffeescript Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'coffeescript',
      port: 3211,
      filePaths: {
        client: 'client/main.coffee',
        server: 'server/main.coffee',
        test: 'tests/main.coffee',
      },
      customAssertions: {
        afterCreate: assertReact19Dependencies,
      },
    }),
  );

  describe(
    'Full Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'full',
      port: 3204,
      filePaths: {
        client: 'client/main.js',
        server: 'server/main.js',
        test: 'imports/api/links/methods.tests.js',
      },
      customAssertions: {
        afterRun: ({ port }) => assertWildcardNotFoundRoute(port),
      },
    })
  );

  describe(
    'Pnpm Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'pnpm',
      port: 3222,
      meteorAppPath: 'apps/app',
      packageManager: 'pnpm',
      filePaths: {
        client: 'client/main.js',
        server: 'server/main.js',
        test: 'tests/main.test.js',
      },
      customAssertions: {
        async afterCreate({ tempDir, appDir, packageJsonPath }) {
          expect(
            await fs.pathExists(path.join(tempDir, 'pnpm-workspace.yaml'))
          ).toBe(true);
          expect(
            await fs.pathExists(path.join(tempDir, 'pnpm-lock.yaml'))
          ).toBe(true);
          expect(
            await fs.pathExists(path.join(appDir, '.meteor', 'release'))
          ).toBe(true);
          expect(
            await fs.pathExists(
              path.join(appDir, 'node_modules', '@example', 'shared')
            )
          ).toBe(true);

          const workspaceName = path.basename(tempDir);
          const rootPackageJson = await fs.readJson(
            path.join(tempDir, 'package.json')
          );
          const appPackageJson = await fs.readJson(
            path.join(appDir, 'package.json')
          );
          expect(rootPackageJson.name).toBe(workspaceName);
          expect(appPackageJson.name).toBe(`${workspaceName}-app`);
          expect(appPackageJson.meteor.autoInstallDeps).toBeUndefined();
          expect(appPackageJson.dependencies['@example/shared']).toBe(
            'workspace:*'
          );

          await assertPnpmAutoInstall({
            tempDir,
            appDir,
            packageJsonPath,
          });
        },
        afterRun: assertPnpmRuntime,
        afterRunProduction: assertPnpmRuntime,
        afterRunBuiltApp: assertPnpmBrowser,
        async afterTestOnce({ result }) {
          await waitForMeteorOutput(
            result.outputLines,
            /pnpm workspace packages compiled/,
          );
          await waitForMeteorOutput(
            result.outputLines,
            /pnpm transitive dependencies resolved/,
          );
        },
        async afterReset({ tempDir }) {
          expect(
            await fs.pathExists(path.join(tempDir, 'node_modules'))
          ).toBe(true);
          expect(
            await fs.pathExists(path.join(tempDir, 'pnpm-lock.yaml'))
          ).toBe(true);
        },
      },
    })
  );

  describe(
    'PWA Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'pwa',
      port: 3214,
      filePaths: {
        client: 'client/main.js',
        server: 'server/main.js',
        test: 'tests/main.js',
      },
      customAssertions: {
        afterCreate: ({ tempDir }) =>
          appendFileContent(tempDir, 'server/main.js', { content: NEGOTIATED_ROUTE }),
        afterRun: ({ port }) =>
          assertPwaInstallable({ port, swPath: '/sw.js?dev=1' }),
        afterRunProduction: async ({ port, meteorProcess }) => {
          await assertPwaInstallable({ port, swPath: '/sw.js' });
          await assertPwaDataFetchBypassesPageCache({ port });
          await assertPwaLoadsOffline({ port, meteorProcess });
        },
      },
    }),
  );

  // A path-prefixed ROOT_URL (https://example.com/app) serves everything under
  // the prefix, so every PWA URL has to follow. Production only: in development
  // the boilerplate injects the Rspack client script without the prefix
  // (packages/boilerplate-generator/template-web.browser.js), so no app code
  // runs under a prefix until that is fixed. The rest of the lifecycle is
  // prefix-agnostic and already covered above.
  describe('PWA Skeleton / path prefix /', () => {
    const port = 3215;
    const prefix = '/app';
    const env = { ROOT_URL: `http://localhost:${port}${prefix}` };
    let tempDir;
    let meteorProcess;

    beforeAll(async () => {
      await killProcessByPort(port);
      const result = await createMeteorApp('pwa', 'pwa');
      tempDir = result.tempDir;
      await result.meteorProcess;
      await linkLocalRspack(tempDir);
    }, 360_000);

    afterAll(async () => {
      await cleanupTempDir(tempDir);
    });

    afterEach(async () => {
      await resetPlaywrightPage();
      await killMeteorProcess(meteorProcess);
      meteorProcess = null;
      await killProcessByPort(port);
    });

    test('"meteor run --production" / serves the PWA under the prefix', async () => {
      ({ meteorProcess } = await runMeteorApp(tempDir, port, {
        waitForOutput: '=> App running at',
        // The helper's readiness probe hits `/`, which is a 404 under a prefix.
        skipWaitOn: true,
        commandOptions: ['--production'],
        env,
      }));
      await page.goto(`http://localhost:${port}${prefix}/`);
      await page.waitForSelector('h1');
      await assertPwaInstallable({ port, prefix, swPath: `${prefix}/sw.js` });
      await assertPwaLoadsOffline({ port, meteorProcess });
    });
  });

  // Offline data: the `offline` package keeps the published links and the calls
  // to `links.insert` on the device. Production only, so that the app shell
  // comes from the service worker while the server is down.
  describe('PWA Skeleton / offline data /', () => {
    const port = 3217;
    const origin = `http://localhost:${port}`;
    let tempDir;
    let meteorProcess;

    const startProduction = async () => {
      ({ meteorProcess } = await runMeteorApp(tempDir, port, {
        waitForOutput: '=> App running at',
        commandOptions: ['--production'],
      }));
    };
    const stopServer = async () => {
      await killMeteorProcess(meteorProcess);
      meteorProcess = null;
      await killProcessByPort(port);
    };
    const waitForStatus = (text) =>
      page.waitForFunction(
        (expected) => document.querySelector('.offline-status')?.textContent.trim() === expected,
        text,
        { timeout: 30_000 },
      );

    beforeAll(async () => {
      await killProcessByPort(port);
      const result = await createMeteorApp('pwa', 'pwa');
      tempDir = result.tempDir;
      await result.meteorProcess;
      await linkLocalRspack(tempDir);
      await appendFileContent(tempDir, 'server/main.js', { content: LINKS_ROUTE });
    }, 360_000);

    afterAll(async () => {
      await cleanupTempDir(tempDir);
    });

    afterEach(async () => {
      await resetPlaywrightPage();
      await stopServer();
    });

    test('"meteor run --production" / keeps a link added offline and sends it once on reconnection', async () => {
      await startProduction();
      await page.goto(`${origin}/`);
      await page.waitForSelector('h1');
      // The worker has to control the page before the server goes away.
      await assertPwaInstallable({ port, swPath: '/sw.js' });
      await waitForStatus('Online');

      await stopServer();
      await waitForStatus('Offline');
      await page.fill('.link-form input[name="title"]', 'Meteor');
      await page.fill('.link-form input[name="url"]', 'https://www.meteor.com/');
      await page.click('.link-form button');
      // The Method stub shows the link at once; the call waits for the server.
      await page.waitForSelector('.links li:has-text("Meteor")');
      await waitForStatus('Offline, 1 waiting to be sent');

      // A reload with the server still down: the shell comes from the worker,
      // the link and the pending call from the device.
      await page.reload({ waitUntil: 'load' });
      await page.waitForSelector('.links li:has-text("Meteor")');
      await waitForStatus('Offline, 1 waiting to be sent');
      console.log('✅ Link and pending call survived a reload with the server down');

      await startProduction();
      await page.evaluate(() => Meteor.reconnect());
      await waitForStatus('Online');
      const links = await (await page.request.get(`${origin}${LINKS_PATH}`)).json();
      expect(links.map((link) => link.title)).toEqual(['Meteor']);
      await page.waitForSelector('.links li:has-text("Meteor")');
      expect(await page.locator('.links li').count()).toBe(1);
      console.log('✅ Pending call sent once on reconnection, link in the database');

      // A link removed while the app was closed: the next start shows it from
      // the device, then the server's data replaces the copy.
      await page.goto('about:blank');
      await page.request.delete(`${origin}${LINKS_PATH}`);
      await stopServer();
      await page.goto(`${origin}/`);
      await page.waitForSelector('.links li:has-text("Meteor")');
      await startProduction();
      await page.evaluate(() => Meteor.reconnect());
      await waitForStatus('Online');
      await page.waitForFunction(() => document.querySelectorAll('.links li').length === 0, null, { timeout: 30_000 });
      console.log('✅ Link removed while the app was closed left the device with the first data from the server');
    }, 300_000);
  });

  describe(
    'React Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'react',
      port: 3205,
      filePaths: {
        client: 'client/main.jsx',
        server: 'server/main.js',
        test: 'tests/main.js',
      },
      bodyStyles: {
        'font-family': process.platform === 'darwin'
          ? 'Inter, -apple-system, "system-ui", "Segoe UI", Roboto, sans-serif'
          : 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        padding: '10px',
      },
      customAssertions: {
        afterCreate: assertReact19Dependencies,
      },
    }),
  );

  describe(
    'Solid Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'solid',
      port: 3206,
      filePaths: {
        client: 'client/main.js',
        server: 'server/main.js',
        test: 'tests/main.js',
      },
    }),
  );

  describe(
    'Svelte Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'svelte',
      port: 3207,
      filePaths: {
        client: 'client/main.js',
        server: 'server/main.js',
        test: 'tests/main.js',
      },
    }),
  );

  describe(
    'Tailwind Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'tailwind',
      port: 3208,
      filePaths: {
        client: 'client/main.tsx',
        server: 'server/main.ts',
        test: 'tests/main.ts',
      },
      customAssertions: {
        afterCreate: assertReact19Dependencies,
        afterRun: async () => {
          // Verify Tailwind styles for '.bg-gray-100' element
          await assertStyles('.bg-gray-100', {
            ['background-color']: 'oklch(0.967 0.003 264.542)',
          });
        },
        afterRunProduction: async () => {
          // Verify Tailwind styles for '.bg-gray-100' element
          await assertStyles('.bg-gray-100', {
            ['background-color']: 'lab(96.1596 -0.0823438 -1.13575)',
          });
        },
      },
    })
  );

  describe(
    'Typescript Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'typescript',
      port: 3209,
      // The tsgo HMR regression exercises the candidate's output tracker.
      // typescript.test.js retains the published-package release lane.
      forceLocalRspack: true,
      filePaths: {
        client: 'client/main.tsx',
        server: 'server/main.ts',
        test: 'tests/main.ts',
      },
      customAssertions: {
        async afterCreate({ tempDir }) {
          await assertReact19Dependencies({ tempDir }, true);
          await fs.appendFile(
            path.join(tempDir, 'server/main.ts'),
            "\nMeteor.methods({ 'e2e.serverPid'() { return process.pid; } });\n",
          );
        },
        async afterRun(context) {
          await assertTsgoClientHmr(context);
          await assertTsgoTypeChecker(context);
        },
      },
    }),
  );

  describe(
    "Typescript Tailwind Skeleton /",
    testMeteorSkeleton({
      skeletonName: "typescript-tailwind",
      port: 3221,
      filePaths: {
        client: "client/main.tsx",
        server: "server/main.ts",
        test: "tests/main.ts",
      },
      customAssertions: {
        async afterCreate({ tempDir }) {
          await assertReact19Dependencies({ tempDir }, true);
        },
      },
    })
  );

  describe(
    'Vue Skeleton /',
    testMeteorSkeleton({
      skeletonName: 'vue',
      port: 3210,
      filePaths: {
        client: 'client/main.js',
        server: 'server/main.js',
        test: 'tests/main.js',
      },
    }),
  );
});

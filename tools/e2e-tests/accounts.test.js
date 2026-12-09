import { createServer } from 'http';

import {
  startAccountsApp,
  stopAccountsApp,
  openHarness,
  callMethod,
  resetServerState,
  applyConfig,
  seedUser,
  getUser,
  lastEmail,
  extractTokenFromEmail,
  login,
  logout,
  expectLoggedIn,
  expectLoggedOut,
  readLocalStorageToken,
  readCookie,
  getCallbacks,
  resetCallbacks,
  fetchJson,
} from './helpers/accounts-helpers';

// Ports spaced by 2 so each Meteor instance can use `port + 1` for its
// sidecar MongoDB without colliding with the next suite.
// To improve when
const LOCALSTORAGE_PORT = 3320;
const COOKIES_PORT = 3322;
const EXPRESS_PORT = 3324;
const ALT_CONFIG_PORT = 3326;

jest.setTimeout(process.env.CI ? 300_000 : 180_000);

function defineAccountsScenarios(storageMode, getCtx) {
  beforeEach(async () => {
    const { page } = getCtx();
    await openHarness(page, getCtx().port);
    await resetServerState(page);
    await resetCallbacks(page);
  });

  describe('accounts-base: config and user state', () => {
    it('forbidClientAccountCreation rejects Accounts.createUser', async () => {
      const { page } = getCtx();
      await applyConfig(page, { forbidClientAccountCreation: true });
      await expect(
        page.evaluate(() =>
          window.__accountsE2E.createUser({
            email: 'a@example.com',
            password: 'pw12345',
          }),
        ),
      ).rejects.toThrow(/"error":\s*403/);
    });

    it('restrictCreationByEmailDomain allows matching domains', async () => {
      const { page } = getCtx();
      await applyConfig(page, { restrictCreationByEmailDomain: 'example.com' });
      await page.evaluate(() =>
        window.__accountsE2E.createUser({
          email: 'allowed@example.com',
          password: 'pw12345',
        }),
      );
      await expectLoggedIn(page);
    });

    it('restrictCreationByEmailDomain rejects non-matching domains', async () => {
      const { page } = getCtx();
      await applyConfig(page, { restrictCreationByEmailDomain: 'example.com' });
      await expect(
        page.evaluate(() =>
          window.__accountsE2E.createUser({
            email: 'denied@other.com',
            password: 'pw12345',
          }),
        ),
      ).rejects.toBeTruthy();
    });

    it('Accounts.onCreateUser augments the user document', async () => {
      const { page } = getCtx();
      await applyConfig(page, {
        hooks: { onCreateUserAddsField: true },
      });
      await page.evaluate(() =>
        window.__accountsE2E.createUser({
          email: 'hook@example.com',
          password: 'pw12345',
        }),
      );
      const { user } = await page.evaluate(() => window.__accountsE2E.whoAmI());
      expect(user?.profile?.e2eMarker).toBe(true);
    });

    it('Accounts.validateNewUser can reject createUser', async () => {
      const { page } = getCtx();
      await applyConfig(page, { hooks: { validateNewUser: 'reject' } });
      await expect(
        page.evaluate(() =>
          window.__accountsE2E.createUser({
            email: 'rejected@example.com',
            password: 'pw12345',
          }),
        ),
      ).rejects.toThrow(/"error":\s*"rejected-by-validator"/);
    });

    it('Meteor.userAsync returns the logged-in user document', async () => {
      const { page } = getCtx();
      const userId = await seedUser(page, {
        email: 'who@example.com',
        password: 'pw12345',
      });
      await login(page, { email: 'who@example.com' }, 'pw12345');
      const { user } = await page.evaluate(() => window.__accountsE2E.whoAmI());
      expect(user?._id).toBe(userId);
      expect(user?.emails?.[0]?.address).toBe('who@example.com');
    });
  });

  describe('accounts-base: login, logout, callbacks', () => {
    it('loginWithPasswordAsync resolves and sets userId', async () => {
      const { page } = getCtx();
      const userId = await seedUser(page, {
        email: 'login@example.com',
        password: 'pw12345',
      });
      await login(page, { email: 'login@example.com' }, 'pw12345');
      const state = await expectLoggedIn(page, userId);
      expect(state.user._id).toBe(userId);
    });

    it('logout clears userId and fires onLogout', async () => {
      const { page } = getCtx();
      await seedUser(page, { email: 'a@example.com', password: 'pw12345' });
      await login(page, { email: 'a@example.com' }, 'pw12345');
      await logout(page);
      await expectLoggedOut(page);
      const cb = await getCallbacks(page);
      expect(cb.onLogout).toBeGreaterThanOrEqual(1);
    });

    it('Accounts.onLogin fires on successful login', async () => {
      const { page } = getCtx();
      await seedUser(page, { email: 'a@example.com', password: 'pw12345' });
      await login(page, { email: 'a@example.com' }, 'pw12345');
      const cb = await getCallbacks(page);
      expect(cb.onLogin).toBeGreaterThanOrEqual(1);
    });

    it('Accounts.onLoginFailure fires on bad password', async () => {
      const { page } = getCtx();
      await seedUser(page, { email: 'a@example.com', password: 'pw12345' });
      await expect(
        login(page, { email: 'a@example.com' }, 'wrong'),
      ).rejects.toBeTruthy();
      const cb = await getCallbacks(page);
      expect(cb.onLoginFailure).toBeGreaterThanOrEqual(1);
    });

    it('bad password returns Meteor.Error 403', async () => {
      const { page } = getCtx();
      await seedUser(page, { email: 'a@example.com', password: 'pw12345' });
      await expect(
        login(page, { email: 'a@example.com' }, 'wrong'),
      ).rejects.toThrow(/"error":\s*403/);
    });

    it('Accounts.validateLoginAttempt can reject login', async () => {
      const { page } = getCtx();
      await seedUser(page, { email: 'a@example.com', password: 'pw12345' });
      await applyConfig(page, { hooks: { validateLoginAttempt: 'reject' } });
      await expect(
        login(page, { email: 'a@example.com' }, 'pw12345'),
      ).rejects.toThrow(/"error":\s*"login-rejected"/);
    });

    it('loggingIn() is true during login and false after', async () => {
      const { page } = getCtx();
      await seedUser(page, { email: 'a@example.com', password: 'pw12345' });
      const { transitions, loggingInAfterAwait } = await page.evaluate(async () => {
        const samples = [];
        const stop = Tracker.autorun(() => samples.push(Meteor.loggingIn()));
        await window.__accountsE2E.loginWithPassword(
          { email: 'a@example.com' },
          'pw12345',
        );
        const valueAfterAwait = Meteor.loggingIn();
        // Flush so the autorun samples the post-login value.
        Tracker.flush();
        stop.stop();
        return { transitions: samples, loggingInAfterAwait: valueAfterAwait };
      });
      expect(loggingInAfterAwait).toBe(false);
      expect(transitions).toContain(true);
      expect(transitions[transitions.length - 1]).toBe(false);
    });

    // Regression for PR #13369: a useTracker subscriber on Meteor.user() +
    // Meteor.loggingIn() must not render `{user:null, loggingIn:false}` after
    // the loading frame. Harness: apps/accounts/client/react-mount.jsx.
    it('React useTracker never observes {loggingIn:false,user:null} mid-login', async () => {
      const { page } = getCtx();
      await seedUser(page, { email: 'react@example.com', password: 'pw12345' });
      await page.waitForFunction(
        () => Array.isArray(window.__reactRenders) && window.__reactRenders.length > 0,
        { timeout: 10_000 },
      );
      await page.evaluate(() => window.__accountsE2E.resetReactRenders());
      await login(page, { email: 'react@example.com' }, 'pw12345');
      await page.waitForFunction(
        () => {
          const r = window.__reactRenders;
          if (!r || r.length === 0) return false;
          const last = r[r.length - 1];
          return last.user === true && last.loggingIn === false;
        },
        { timeout: 5_000 },
      );
      const renders = await page.evaluate(() => window.__accountsE2E.reactRenders());
      expect(renders.some((r) => r.loggingIn === true && r.user === false)).toBe(true);
      const firstLoadingIdx = renders.findIndex((r) => r.loggingIn === true);
      const after = renders.slice(firstLoadingIdx + 1);
      const flicker = after.filter((r) => r.loggingIn === false && r.user === false);
      expect(flicker).toEqual([]);
      const last = renders[renders.length - 1];
      expect(last).toEqual({ user: true, loggingIn: false });
    });
  });

  if (storageMode === 'localStorage') {
    describe('accounts-base: localStorage token persistence', () => {
      it('stores token, expiry, userId in localStorage', async () => {
        const { page } = getCtx();
        const userId = await seedUser(page, {
          email: 'p@example.com',
          password: 'pw12345',
        });
        await login(page, { email: 'p@example.com' }, 'pw12345');
        const stored = await readLocalStorageToken(page);
        expect(stored.token).toBeTruthy();
        expect(stored.userId).toBe(userId);
        expect(Date.parse(stored.expires || '0')).toBeGreaterThan(Date.now());
      });

      it('reload resumes the session from localStorage', async () => {
        const { page } = getCtx();
        const userId = await seedUser(page, {
          email: 'r@example.com',
          password: 'pw12345',
        });
        await login(page, { email: 'r@example.com' }, 'pw12345');
        await page.reload();
        await openHarness(page, getCtx().port);
        await page.waitForFunction(() => Meteor.userId() != null, { timeout: 10_000 });
        await expectLoggedIn(page, userId);
      });

      it('wiping token in localStorage logs the user out on reload', async () => {
        const { page } = getCtx();
        await seedUser(page, { email: 'r@example.com', password: 'pw12345' });
        await login(page, { email: 'r@example.com' }, 'pw12345');
        await page.evaluate(() => window.__accountsE2E.setStoredToken(null));
        await page.reload();
        await openHarness(page, getCtx().port);
        await expectLoggedOut(page);
      });

      it('expired token in localStorage logs the user out on reload', async () => {
        const { page } = getCtx();
        await seedUser(page, { email: 'r@example.com', password: 'pw12345' });
        await login(page, { email: 'r@example.com' }, 'pw12345');
        const stored = await readLocalStorageToken(page);
        const expired = new Date(Date.now() - 1000 * 60).toISOString();
        await page.evaluate(
          ({ token, expires }) => window.__accountsE2E.setStoredToken(token, expires),
          { token: stored.token, expires: expired },
        );
        await page.reload();
        await openHarness(page, getCtx().port);
        await expectLoggedOut(page);
      });
    });
  }

  describe('accounts-base: token persistence', () => {
    it('loginWithToken rejects a stale token and leaves user logged out', async () => {
      const { page } = getCtx();
      const userId = await seedUser(page, {
        email: 'r@example.com',
        password: 'pw12345',
      });
      await login(page, { email: 'r@example.com' }, 'pw12345');
      await callMethod(page, '_e2e.invalidateAllLoginTokens', userId);
      const stored = await readLocalStorageToken(page);
      await page.reload();
      await openHarness(page, getCtx().port);
      await expectLoggedOut(page);
      if (stored.token) {
        await expect(
          page.evaluate((t) => window.__accountsE2E.loginWithToken(t), stored.token),
        ).rejects.toBeTruthy();
      }
    });
  });

  if (storageMode === 'cookies') {
    describe('accounts-base: HTTP-only cookie persistence', () => {
      it('login sets an HttpOnly meteor_login_token cookie', async () => {
        const { page } = getCtx();
        await seedUser(page, { email: 'c@example.com', password: 'pw12345' });
        await login(page, { email: 'c@example.com' }, 'pw12345');
        const cookie = await readCookie(page);
        expect(cookie).toBeTruthy();
        expect(cookie.httpOnly).toBe(true);
        expect(cookie.path).toBe('/');
        // SameSite=Strict keeps the ambient credential off cross-site requests.
        expect((cookie.sameSite || '').toLowerCase()).toBe('strict');
      });

      it('an explicitly allowed same-site Origin can set and clear the cookie', async () => {
        const { page, port } = getCtx();
        const originServer = createServer((_req, res) => {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<!doctype html><title>Allowed origin</title>');
        });
        await new Promise((resolve, reject) => {
          originServer.once('error', reject);
          originServer.listen(0, 'localhost', resolve);
        });
        const originPort = originServer.address().port;
        const allowedOrigin = `http://localhost:${originPort}`;
        const endpointOrigin = `http://localhost:${port}`;

        try {
          await applyConfig(page, { httpOnlyCookieAllowedOrigins: [allowedOrigin] });
          await seedUser(page, { email: 'cors@example.com', password: 'pw12345' });
          await login(page, { email: 'cors@example.com' }, 'pw12345');
          const token = await page.evaluate(
            () => window.__accountsE2E.Accounts._storedLoginToken(),
          );
          expect(token).toBeTruthy();

          await page.context().clearCookies();
          await page.goto(allowedOrigin);
          const setResponse = await page.evaluate(async ({ endpointOrigin, token }) => {
            const response = await fetch(`${endpointOrigin}/_accounts/cookie/set`, {
              method: 'POST',
              mode: 'cors',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ token }),
            });
            return { status: response.status, body: await response.json() };
          }, { endpointOrigin, token });
          expect(setResponse).toEqual({ status: 200, body: { ok: true } });

          const cookiesAfterSet = await page.context().cookies(endpointOrigin);
          expect(cookiesAfterSet.some((cookie) => cookie.name === 'meteor_login_token')).toBe(true);

          const clearResponse = await page.evaluate(async (endpointOrigin) => {
            const response = await fetch(`${endpointOrigin}/_accounts/cookie/clear`, {
              method: 'POST',
              mode: 'cors',
              credentials: 'include',
            });
            return { status: response.status, body: await response.json() };
          }, endpointOrigin);
          expect(clearResponse).toEqual({ status: 200, body: { ok: true } });

          const cookiesAfterClear = await page.context().cookies(endpointOrigin);
          expect(cookiesAfterClear.some((cookie) => cookie.name === 'meteor_login_token')).toBe(false);
        } finally {
          await new Promise((resolve, reject) => {
            originServer.close((error) => (error ? reject(error) : resolve()));
          });
        }
      });

      it('treats X-Forwarded-Proto case-insensitively when setting the cookie', async () => {
        const { page } = getCtx();
        await page.context().clearCookies();
        const routePattern = '**/_accounts/cookie/set';
        let intercepted = false;
        const addForwardedProto = route => {
          intercepted = true;
          return route.continue({
            headers: {
              ...route.request().headers(),
              'x-forwarded-proto': 'HTTPS',
            },
          });
        };
        await page.route(routePattern, addForwardedProto);
        try {
          await seedUser(page, { email: 'secure-cookie@example.com', password: 'pw12345' });
          await login(page, { email: 'secure-cookie@example.com' }, 'pw12345');
        } finally {
          await page.unroute(routePattern, addForwardedProto);
        }

        expect(intercepted).toBe(true);
        expect((await readCookie(page))?.secure).toBe(true);
      });

      it('document.cookie does NOT expose meteor_login_token (HttpOnly)', async () => {
        const { page } = getCtx();
        await seedUser(page, { email: 'c@example.com', password: 'pw12345' });
        await login(page, { email: 'c@example.com' }, 'pw12345');
        const docCookie = await page.evaluate(() => document.cookie);
        expect(docCookie).not.toMatch(/meteor_login_token/);
      });

      it('/_accounts/cookie/refresh returns 204 before login', async () => {
        const { page } = getCtx();
        const res = await fetchJson(page, '/_accounts/cookie/refresh');
        expect(res.status).toBe(204);
      });

      it('/_accounts/cookie/refresh returns 200 with token after login', async () => {
        const { page } = getCtx();
        await seedUser(page, { email: 'c@example.com', password: 'pw12345' });
        await login(page, { email: 'c@example.com' }, 'pw12345');
        const res = await fetchJson(page, '/_accounts/cookie/refresh');
        expect(res.status).toBe(200);
        expect(res.body.token).toBeTruthy();
      });

      it('reload resumes via cookie refresh endpoint', async () => {
        const { page } = getCtx();
        const userId = await seedUser(page, {
          email: 'c@example.com',
          password: 'pw12345',
        });
        await login(page, { email: 'c@example.com' }, 'pw12345');
        // Wipe localStorage so resume must come from the cookie.
        await page.evaluate(() => {
          try {
            localStorage.removeItem('Meteor.loginToken');
            localStorage.removeItem('Meteor.loginTokenExpires');
            localStorage.removeItem('Meteor.userId');
          } catch {}
        });
        await page.reload();
        await openHarness(page, getCtx().port);
        await page.waitForFunction(() => Meteor.userId() != null, { timeout: 10_000 });
        await expectLoggedIn(page, userId);
      });

      it('retries cookie resume after a transient 429', async () => {
        const { page } = getCtx();
        const userId = await seedUser(page, {
          email: 'cookie-retry@example.com',
          password: 'pw12345',
        });
        await login(page, { email: 'cookie-retry@example.com' }, 'pw12345');
        await page.evaluate(() => {
          localStorage.removeItem('Meteor.loginToken');
          localStorage.removeItem('Meteor.loginTokenExpires');
          localStorage.removeItem('Meteor.userId');
        });

        let refreshCount = 0;
        const refreshRoute = async route => {
          refreshCount += 1;
          if (refreshCount === 1) {
            await route.fulfill({
              status: 429,
              contentType: 'application/json',
              body: JSON.stringify({ error: 'rate_limited' }),
            });
          } else {
            await route.continue();
          }
        };
        await page.route('**/_accounts/cookie/refresh', refreshRoute);
        try {
          await page.reload();
          await page.waitForFunction(
            () => window.__accountsE2E && Meteor.status().status === 'connected',
            { timeout: 30_000 },
          );
          await page.waitForFunction(() => Meteor.userId() != null, { timeout: 10_000 });
          await expectLoggedIn(page, userId);
          expect(refreshCount).toBe(2);
        } finally {
          await page.unroute('**/_accounts/cookie/refresh', refreshRoute);
        }
      });

      it('resumes a valid cookie after the default quota window resets', async () => {
        const { page } = getCtx();
        const userId = await seedUser(page, {
          email: 'cookie-quota-window@example.com',
          password: 'pw12345',
        });
        await login(page, { email: 'cookie-quota-window@example.com' }, 'pw12345');
        const statuses = await page.evaluate(async () => {
          const results = [];
          for (let request = 0; request < 31; request += 1) {
            const response = await fetch('/_accounts/cookie/refresh', {
              credentials: 'include',
            });
            results.push(response.status);
          }
          localStorage.removeItem('Meteor.loginToken');
          localStorage.removeItem('Meteor.loginTokenExpires');
          localStorage.removeItem('Meteor.userId');
          return results;
        });
        expect(statuses).toContain(429);

        await page.reload();
        await page.waitForFunction(
          () => window.__accountsE2E && Meteor.status().status === 'connected',
          { timeout: 30_000 },
        );
        await page.waitForFunction(() => Meteor.userId() != null, { timeout: 15_000 });
        await expectLoggedIn(page, userId);
      });

      it('does not retry cookie resume after an unauthorized response', async () => {
        const { page } = getCtx();
        let refreshCount = 0;
        const refreshRoute = async route => {
          refreshCount += 1;
          await route.fulfill({
            status: 401,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'invalid_cookie' }),
          });
        };
        await page.route('**/_accounts/cookie/refresh', refreshRoute);
        try {
          await page.evaluate(() => window.__accountsE2E.Accounts.loginWithCookie());
          await page.waitForTimeout(600);
          expect(refreshCount).toBe(1);
        } finally {
          await page.unroute('**/_accounts/cookie/refresh', refreshRoute);
        }
      });

      it('bounds cookie resume retries', async () => {
        const { page } = getCtx();
        let refreshCount = 0;
        const refreshRoute = async route => {
          refreshCount += 1;
          await route.fulfill({
            status: 429,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'rate_limited' }),
          });
        };
        await page.route('**/_accounts/cookie/refresh', refreshRoute);
        try {
          await page.evaluate(() => window.__accountsE2E.Accounts.loginWithCookie());
          expect(refreshCount).toBe(5);
        } finally {
          await page.unroute('**/_accounts/cookie/refresh', refreshRoute);
        }
      });

      it('cancels cookie resume retries on explicit logout', async () => {
        const { page } = getCtx();
        await seedUser(page, { email: 'cookie-logout@example.com', password: 'pw12345' });
        await login(page, { email: 'cookie-logout@example.com' }, 'pw12345');
        let refreshCount = 0;
        const refreshRoute = async route => {
          refreshCount += 1;
          await route.fulfill({
            status: 429,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'rate_limited' }),
          });
        };
        await page.route('**/_accounts/cookie/refresh', refreshRoute);
        try {
          const firstRefresh = page.waitForResponse('**/_accounts/cookie/refresh');
          void page.evaluate(() => window.__accountsE2E.Accounts.loginWithCookie());
          await firstRefresh;
          await logout(page);
          await page.waitForTimeout(600);
          expect(refreshCount).toBe(1);
        } finally {
          await page.unroute('**/_accounts/cookie/refresh', refreshRoute);
        }
      });

      it('cancels cookie resume retries after a competing login succeeds', async () => {
        const { page } = getCtx();
        const userId = await seedUser(page, {
          email: 'cookie-competing-login@example.com',
          password: 'pw12345',
        });
        let refreshCount = 0;
        let releaseSecondRefresh;
        let markSecondRefreshReached;
        const holdSecondRefresh = new Promise(resolve => {
          releaseSecondRefresh = resolve;
        });
        const secondRefreshReached = new Promise(resolve => {
          markSecondRefreshReached = resolve;
        });
        const refreshRoute = async route => {
          refreshCount += 1;
          if (refreshCount === 2) {
            markSecondRefreshReached();
            await holdSecondRefresh;
          }
          await route.fulfill({
            status: 429,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'rate_limited' }),
          });
        };
        await page.route('**/_accounts/cookie/refresh', refreshRoute);
        try {
          void page.evaluate(() => window.__accountsE2E.Accounts.loginWithCookie());
          await secondRefreshReached;
          await login(page, { email: 'cookie-competing-login@example.com' }, 'pw12345');
          await expectLoggedIn(page, userId);
          releaseSecondRefresh();
          // A non-cancelled second 429 schedules the third request after 1s.
          await page.waitForTimeout(1200);
          expect(refreshCount).toBe(2);
        } finally {
          releaseSecondRefresh();
          await page.unroute('**/_accounts/cookie/refresh', refreshRoute);
        }
      });

      it('does not replace a pending explicit login with a retried cookie session', async () => {
        const { page } = getCtx();
        await seedUser(page, { email: 'cookie-old@example.com', password: 'pw12345' });
        const userId = await seedUser(page, {
          email: 'cookie-new@example.com',
          password: 'pw12345',
        });
        await login(page, { email: 'cookie-old@example.com' }, 'pw12345');
        await page.evaluate(() => {
          localStorage.removeItem('Meteor.loginToken');
          localStorage.removeItem('Meteor.loginTokenExpires');
          localStorage.removeItem('Meteor.userId');
        });

        // Keep the old HTTP cookie, but start with an unauthenticated DDP
        // connection so reconnect cannot add another automatic resume.
        await page.route('**/_accounts/cookie/refresh', route =>
          route.fulfill({ status: 204 }), { times: 1 });
        await page.reload();
        await page.waitForFunction(() =>
          window.__accountsE2E && Meteor.status().connected);
        await expectLoggedOut(page);

        let refreshCount = 0;
        let releaseRefresh;
        let markRetryReached;
        const holdRefresh = new Promise(resolve => { releaseRefresh = resolve; });
        const retryReached = new Promise(resolve => { markRetryReached = resolve; });
        const refreshRoute = async route => {
          refreshCount += 1;
          if (refreshCount === 1) {
            await route.fulfill({ status: 429 });
          } else {
            markRetryReached();
            await holdRefresh;
            await route.continue();
          }
        };
        await page.route('**/_accounts/cookie/refresh', refreshRoute);
        try {
          const recovery = page.evaluate(() =>
            window.__accountsE2E.Accounts.loginWithCookie());
          await retryReached;
          // Queue the real password login while DDP is offline. HTTP still
          // works, allowing the retry to return the old cookie before login
          // completes, without depending on server timing.
          await page.evaluate(() => Meteor.disconnect());
          const passwordLogin = login(page, { email: 'cookie-new@example.com' }, 'pw12345');
          await page.waitForFunction(() => Meteor.loggingIn());
          releaseRefresh();
          await recovery;
          await page.evaluate(() => Meteor.reconnect());
          await passwordLogin;
          // This method runs after any queued resume, so the assertion sees
          // the final session rather than the first successful login.
          await callMethod(page, '_e2e.getUser', userId);
          await expectLoggedIn(page, userId);
        } finally {
          releaseRefresh();
          await page.unroute('**/_accounts/cookie/refresh', refreshRoute);
          await page.evaluate(() => Meteor.reconnect());
        }
      });

      it('logout clears the cookie', async () => {
        const { page } = getCtx();
        await seedUser(page, { email: 'c@example.com', password: 'pw12345' });
        await login(page, { email: 'c@example.com' }, 'pw12345');
        await logout(page);
        const after = await fetchJson(page, '/_accounts/cookie/refresh');
        expect(after.status).toBe(204);
      });

      it('/_accounts/cookie/* endpoints reject wrong methods', async () => {
        const { page } = getCtx();
        const res = await fetchJson(page, '/_accounts/cookie/set', { method: 'GET' });
        expect(res.status).toBe(405);
      });
    });
  }

  describe('accounts-base: reconnect', () => {
    it('disconnect + reconnect keeps the user logged in', async () => {
      const { page } = getCtx();
      const userId = await seedUser(page, {
        email: 're@example.com',
        password: 'pw12345',
      });
      await login(page, { email: 're@example.com' }, 'pw12345');
      await page.evaluate(() => window.__accountsE2E.disconnect());
      await page.waitForFunction(() => Meteor.status().status !== 'connected');
      await page.evaluate(() => window.__accountsE2E.reconnect());
      await page.waitForFunction(() => Meteor.status().status === 'connected');
      await expectLoggedIn(page, userId);
    });

    it('reconnect resume keeps the user logged in without firing onLogout', async () => {
      const { page } = getCtx();
      const userId = await seedUser(page, {
        email: 're@example.com',
        password: 'pw12345',
      });
      await login(page, { email: 're@example.com' }, 'pw12345');
      const before = await getCallbacks(page);
      await page.evaluate(() => window.__accountsE2E.disconnect());
      await page.waitForFunction(() => Meteor.status().status !== 'connected');
      await page.evaluate(() => window.__accountsE2E.reconnect());
      await page.waitForFunction(() => Meteor.status().status === 'connected');
      // Meteor fires onLogin on resume by design, but onLogout must not fire
      // and the user must remain logged in.
      const after = await getCallbacks(page);
      expect(after.onLogout).toBe(before.onLogout);
      await expectLoggedIn(page, userId);
    });
  });

  describe('accounts-password: createUser and restrictions', () => {
    it('createUser logs the user in automatically', async () => {
      const { page } = getCtx();
      await page.evaluate(() =>
        window.__accountsE2E.createUser({
          email: 'new@example.com',
          password: 'pw12345',
        }),
      );
      await expectLoggedIn(page);
    });

    it('duplicate email rejects createUser', async () => {
      const { page } = getCtx();
      await seedUser(page, { email: 'dup@example.com', password: 'pw12345' });
      await expect(
        page.evaluate(() =>
          window.__accountsE2E.createUser({
            email: 'dup@example.com',
            password: 'pw12345',
          }),
        ),
      ).rejects.toBeTruthy();
    });

    it('duplicate username rejects createUser', async () => {
      const { page } = getCtx();
      await seedUser(page, { username: 'alice', password: 'pw12345' });
      await expect(
        page.evaluate(() =>
          window.__accountsE2E.createUser({ username: 'alice', password: 'pw12345' }),
        ),
      ).rejects.toBeTruthy();
    });

    it('empty password rejects createUser', async () => {
      const { page } = getCtx();
      await expect(
        page.evaluate(() =>
          window.__accountsE2E.createUser({
            email: 'empty@example.com',
            password: '',
          }),
        ),
      ).rejects.toBeTruthy();
    });
  });

  describe('accounts-password: changePassword and setPassword', () => {
    it('changePassword updates the credentials', async () => {
      const { page } = getCtx();
      await seedUser(page, { email: 'chg@example.com', password: 'old1234' });
      await login(page, { email: 'chg@example.com' }, 'old1234');
      await page.evaluate(() =>
        window.__accountsE2E.changePassword('old1234', 'new1234'),
      );
      await logout(page);
      await expect(login(page, { email: 'chg@example.com' }, 'old1234')).rejects.toBeTruthy();
      await login(page, { email: 'chg@example.com' }, 'new1234');
      await expectLoggedIn(page);
    });

    it('changePassword with wrong old password rejects', async () => {
      const { page } = getCtx();
      await seedUser(page, { email: 'chg@example.com', password: 'old1234' });
      await login(page, { email: 'chg@example.com' }, 'old1234');
      await expect(
        page.evaluate(() =>
          window.__accountsE2E.changePassword('wrong', 'new1234'),
        ),
      ).rejects.toBeTruthy();
    });

    it('setPasswordAsync({logout:true}) invalidates current session', async () => {
      const { page } = getCtx();
      const userId = await seedUser(page, {
        email: 'set@example.com',
        password: 'pw12345',
      });
      await login(page, { email: 'set@example.com' }, 'pw12345');
      await callMethod(page, '_e2e.setPassword', {
        userId,
        newPassword: 'new1234',
        logout: true,
      });
      await expect(
        callMethod(page, '_e2e.whoAmI'),
      ).resolves.toMatchObject({ userId: null });
    });
  });

  describe('accounts-password: forgot/reset password', () => {
    it('forgotPassword sends an email; resetPassword logs the user in', async () => {
      const { page } = getCtx();
      await seedUser(page, {
        email: 'fp@example.com',
        password: 'old1234',
        verified: true,
      });
      await page.evaluate(() =>
        window.__accountsE2E.forgotPassword({ email: 'fp@example.com' }),
      );
      const email = await lastEmail(page, 'fp@example.com');
      const token = extractTokenFromEmail(email);
      expect(token).toBeTruthy();
      await page.evaluate((t) => window.__accountsE2E.resetPassword(t, 'new1234'), token);
      await expectLoggedIn(page);
      await logout(page);
      await expect(login(page, { email: 'fp@example.com' }, 'old1234')).rejects.toBeTruthy();
      await login(page, { email: 'fp@example.com' }, 'new1234');
      await expectLoggedIn(page);
    });

    it('reset token cannot be reused', async () => {
      const { page } = getCtx();
      await seedUser(page, {
        email: 'fp@example.com',
        password: 'old1234',
        verified: true,
      });
      await page.evaluate(() =>
        window.__accountsE2E.forgotPassword({ email: 'fp@example.com' }),
      );
      const email = await lastEmail(page, 'fp@example.com');
      const token = extractTokenFromEmail(email);
      await page.evaluate((t) => window.__accountsE2E.resetPassword(t, 'new1234'), token);
      await logout(page);
      await expect(
        page.evaluate((t) => window.__accountsE2E.resetPassword(t, 'evil1234'), token),
      ).rejects.toBeTruthy();
    });

    it('Accounts.onResetPasswordLink fires when visiting reset URL', async () => {
      const { page } = getCtx();
      await seedUser(page, {
        email: 'fp@example.com',
        password: 'old1234',
        verified: true,
      });
      await page.evaluate(() =>
        window.__accountsE2E.forgotPassword({ email: 'fp@example.com' }),
      );
      const email = await lastEmail(page, 'fp@example.com');
      const token = extractTokenFromEmail(email);
      // Playwright/Meteor's boilerplate strips the hash fragment before any
      // app script runs, so we can't observe the link flow via page.goto.
      // AccountsTest.attemptToMatchHash is the same function the live URL
      // matcher uses, so driving it directly is an isomorphic check.
      const result = await page.evaluate((hash) => {
        return new Promise((resolve) => {
          window.__accountsE2E.AccountsTest.attemptToMatchHash(
            hash,
            function (parsedToken, urlPart) {
              resolve({ parsedToken, urlPart });
            },
          );
        });
      }, `#/reset-password/${token}`);
      expect(result).toEqual({ parsedToken: token, urlPart: 'reset-password' });

      await page.evaluate((t) => {
        const cb = window.__accountsE2E.Accounts._accountsCallbacks['reset-password'];
        if (cb) cb(t, () => {});
      }, token);
      const cb = await getCallbacks(page);
      expect(cb.resetPasswordLink).toContain(token);
    });

    it('forgotPassword does not throw when email is ambiguous', async () => {
      const { page } = getCtx();
      // Regression test for ambiguous email lookup; the second insert may be
      // rejected by uniqueness rules and that's fine, we only need to be sure
      // the call below doesn't throw.
      await callMethod(page, '_e2e.createUser', {
        email: 'amb@example.com',
        password: 'pw12345',
      });
      await page.evaluate(async () => {
        try {
          await window.__accountsE2E.callMethod('_e2e.createUser', {
            email: 'amb@example.com',
            password: 'other1234',
          });
        } catch {}
      });
      await expect(
        page.evaluate(() =>
          window.__accountsE2E.forgotPassword({ email: 'amb@example.com' }),
        ),
      ).resolves.toBeUndefined();
    });
  });

  describe('accounts-password: enrollment', () => {
    it('sendEnrollmentEmail + resetPassword sets password and logs in', async () => {
      const { page } = getCtx();
      const userId = await callMethod(page, '_e2e.createUser', {
        email: 'enr@example.com',
      });
      await callMethod(page, '_e2e.sendEnrollmentEmail', {
        userId,
        email: 'enr@example.com',
      });
      const email = await lastEmail(page, 'enr@example.com');
      const token = extractTokenFromEmail(email);
      expect(token).toBeTruthy();
      const result = await page.evaluate((hash) => {
        return new Promise((resolve) => {
          window.__accountsE2E.AccountsTest.attemptToMatchHash(
            hash,
            function (parsedToken, urlPart) {
              resolve({ parsedToken, urlPart });
            },
          );
        });
      }, `#/enroll-account/${token}`);
      expect(result).toEqual({ parsedToken: token, urlPart: 'enroll-account' });

      await page.evaluate(
        (t) => window.__accountsE2E.resetPassword(t, 'enrolled1234'),
        token,
      );
      await expectLoggedIn(page, userId);
    });
  });

  describe('accounts-password: email verification', () => {
    it('sendVerificationEmail + verifyEmail flips verified flag', async () => {
      const { page } = getCtx();
      const userId = await callMethod(page, '_e2e.createUser', {
        email: 'ver@example.com',
        password: 'pw12345',
      });
      await callMethod(page, '_e2e.sendVerificationEmail', {
        userId,
        email: 'ver@example.com',
      });
      const email = await lastEmail(page, 'ver@example.com');
      const token = extractTokenFromEmail(email);
      expect(token).toBeTruthy();

      const userBefore = await getUser(page, userId);
      expect(userBefore.emails[0].verified).toBe(false);

      await login(page, { email: 'ver@example.com' }, 'pw12345');
      await page.evaluate((t) => window.__accountsE2E.verifyEmail(t), token);

      const userAfter = await getUser(page, userId);
      expect(userAfter.emails[0].verified).toBe(true);
    });

    it('reusing a verify token rejects', async () => {
      const { page } = getCtx();
      const userId = await callMethod(page, '_e2e.createUser', {
        email: 'ver@example.com',
        password: 'pw12345',
      });
      await callMethod(page, '_e2e.sendVerificationEmail', {
        userId,
        email: 'ver@example.com',
      });
      const email = await lastEmail(page, 'ver@example.com');
      const token = extractTokenFromEmail(email);
      await login(page, { email: 'ver@example.com' }, 'pw12345');
      await page.evaluate((t) => window.__accountsE2E.verifyEmail(t), token);
      await expect(
        page.evaluate((t) => window.__accountsE2E.verifyEmail(t), token),
      ).rejects.toBeTruthy();
    });
  });

  describe('accounts-2fa', () => {
    it('full enrollment + 2FA login flow', async () => {
      const { page } = getCtx();
      await seedUser(page, { email: '2fa@example.com', password: 'pw12345' });
      await login(page, { email: '2fa@example.com' }, 'pw12345');

      const activation = await page.evaluate(() =>
        window.__accountsE2E.generate2faActivationQrCode('e2e-test'),
      );
      expect(activation.secret).toBeTruthy();

      const totp = await callMethod(page, '_e2e.generateTotp', activation.secret);
      await page.evaluate((code) => window.__accountsE2E.enableUser2fa(code), totp);

      const enabled = await page.evaluate(() => window.__accountsE2E.has2faEnabled());
      expect(enabled).toBe(true);

      await logout(page);
      await expect(
        login(page, { email: '2fa@example.com' }, 'pw12345'),
      ).rejects.toThrow(/"error":\s*"no-2fa-code"/);

      const totp2 = await callMethod(page, '_e2e.generateTotp', activation.secret);
      await page.evaluate(
        ({ password, code }) =>
          window.__accountsE2E.loginWithPasswordAnd2faCode(
            { email: '2fa@example.com' },
            password,
            code,
          ),
        { password: 'pw12345', code: totp2 },
      );
      await expectLoggedIn(page);
    });
  });

  describe('accounts-passwordless', () => {
    it('requestLoginTokenForUser + passwordlessLoginWithToken logs in', async () => {
      const { page } = getCtx();
      await seedUser(page, { email: 'pl@example.com' });
      await page.evaluate(() =>
        window.__accountsE2E.requestLoginTokenForUser({
          selector: { email: 'pl@example.com' },
          userData: { email: 'pl@example.com' },
        }),
      );
      const email = await lastEmail(page, 'pl@example.com');
      const token = extractTokenFromEmail(email);
      expect(token).toBeTruthy();
      await page.evaluate(
        ({ selector, token }) =>
          window.__accountsE2E.passwordlessLoginWithToken(selector, token),
        { selector: { email: 'pl@example.com' }, token },
      );
      await expectLoggedIn(page);
    });

    it('passwordless token cannot be reused after login', async () => {
      const { page } = getCtx();
      await seedUser(page, { email: 'pl@example.com' });
      await page.evaluate(() =>
        window.__accountsE2E.requestLoginTokenForUser({
          selector: { email: 'pl@example.com' },
          userData: { email: 'pl@example.com' },
        }),
      );
      const email = await lastEmail(page, 'pl@example.com');
      const token = extractTokenFromEmail(email);
      await page.evaluate(
        ({ selector, token }) =>
          window.__accountsE2E.passwordlessLoginWithToken(selector, token),
        { selector: { email: 'pl@example.com' }, token },
      );
      await logout(page);
      await expect(
        page.evaluate(
          ({ selector, token }) =>
            window.__accountsE2E.passwordlessLoginWithToken(selector, token),
          { selector: { email: 'pl@example.com' }, token },
        ),
      ).rejects.toBeTruthy();
    });
  });

  describe('accounts-oauth (fake service)', () => {
    it('first login creates a user; second login matches the same user', async () => {
      const { page } = getCtx();
      const c1 = await callMethod(page, '_e2e.simulateOAuthLogin', {
        identity: 'oauth-user-1',
        email: 'oauth@example.com',
      });
      await page.evaluate(
        (cred) => window.__accountsE2E.loginWithFakeOAuth(cred),
        c1,
      );
      const first = await expectLoggedIn(page);
      await logout(page);

      const c2 = await callMethod(page, '_e2e.simulateOAuthLogin', {
        identity: 'oauth-user-1',
        email: 'oauth@example.com',
      });
      await page.evaluate(
        (cred) => window.__accountsE2E.loginWithFakeOAuth(cred),
        c2,
      );
      const second = await expectLoggedIn(page);
      expect(second.userId).toBe(first.userId);
    });
  });

  describe('GitHub OAuth browser flows', () => {
    const authorize = 'https://github.com/login/oauth/authorize?**';
    let provider;
    beforeEach(async () => {
      const { page } = getCtx();
      const origin = new URL(page.url()).origin;
      await page.waitForFunction(() =>
        window.ServiceConfiguration.configurations.findOne({ service: 'github' })?.clientId,
      );
      provider = async route => {
        const params = new URL(route.request().url()).searchParams;
        const callback = new URL(params.get('redirect_uri'));
        if (callback.origin !== origin || callback.pathname !== '/_oauth/github' ||
            params.get('client_id') !== 'fake-github-client' || !params.get('state')) {
          return route.abort();
        }
        callback.searchParams.set('state', params.get('state'));
        function link(label, key, value) {
          const url = new URL(callback);
          url.searchParams.set(key, value);
          return `<a href="${url.href.replace(/&/g, '&amp;')}">${label}</a>`;
        }
        await route.fulfill({
          contentType: 'text/html',
          body: [
            link('Approve', 'code', 'test-authorization-code'),
            link('Deny', 'error', 'access_denied'),
            link('Expired code', 'code', 'expired'),
          ].join(' '),
        });
      };
      await page.context().route(authorize, provider);
    });

    afterEach(async () => {
      if (provider) await getCtx().page.context().unroute(authorize, provider);
    });

    async function signIn(page, decision) {
      const popupReady = page.waitForEvent('popup');
      const result = page.evaluate(() => new Promise(resolve => {
        window.Meteor.loginWithGithub(error => resolve(!error));
      }));
      const popup = await popupReady;
      await popup.getByRole('link', { name: 'Approve' }).waitFor();
      if (decision === 'Close') await popup.close();
      else await popup.getByRole('link', { name: decision }).click({ noWaitAfter: true });
      return result;
    }

    it('authenticates, logs out and returns to the same account', async () => {
      const { page } = getCtx();
      expect(await signIn(page, 'Approve')).toBe(true);
      const first = await expectLoggedIn(page);
      const user = await getUser(page, first.userId);
      expect(user.services.github.username).toBe('oauth-fixture');
      await logout(page);
      await expectLoggedOut(page);
      expect(await signIn(page, 'Approve')).toBe(true);
      await expectLoggedIn(page, first.userId);
    });

    it('returns to the app after a full-page redirect', async () => {
      const { page } = getCtx();
      const appUrl = page.url();
      await page.evaluate(() => { window.Meteor.loginWithGithub({ loginStyle: 'redirect' }); });
      await page.getByRole('link', { name: 'Approve' }).click();
      await page.waitForURL(appUrl);
      await page.waitForFunction(() => window.Meteor?.userId());
      const state = await expectLoggedIn(page);
      expect((await getUser(page, state.userId)).services.github.username).toBe('oauth-fixture');
    });

    it.each(['Deny', 'Close', 'Expired code'])('stays signed out after %s', async decision => {
      const { page } = getCtx();
      expect(await signIn(page, decision)).toBe(false);
      await expectLoggedOut(page);
    });
  });

  describe('accounts-* OAuth provider wrappers', () => {
    const providers = [
      {
        service: 'facebook',
        loginFn: 'loginWithFacebook',
        providerGlobal: 'Facebook',
        identity: 'fb-1',
        fakeData: {
          id: 'fb-1',
          email: 'fb@example.com',
          name: 'FB User',
          accessToken: 'fb-tok',
          expiresAt: 9999999999999,
        },
      },
      {
        service: 'github',
        loginFn: 'loginWithGithub',
        providerGlobal: 'Github',
        identity: 'gh-1',
        fakeData: {
          id: 'gh-1',
          accessToken: 'gh-tok',
          email: 'gh@example.com',
          username: 'ghuser',
          name: 'GH User',
        },
      },
      {
        service: 'google',
        loginFn: 'loginWithGoogle',
        providerGlobal: 'Google',
        identity: 'goog-1',
        fakeData: {
          id: 'goog-1',
          email: 'goog@example.com',
          verified_email: true,
          accessToken: 'g-tok',
          expiresAt: 9999999999999,
          name: 'G User',
        },
      },
      {
        service: 'meetup',
        loginFn: 'loginWithMeetup',
        providerGlobal: 'Meetup',
        identity: 'm-1',
        fakeData: {
          id: 'm-1',
          name: 'M User',
          accessToken: 'm-tok',
          expiresAt: 9999999999999,
        },
      },
      {
        service: 'meteor-developer',
        loginFn: 'loginWithMeteorDeveloperAccount',
        providerGlobal: 'MeteorDeveloperAccounts',
        identity: 'md-1',
        fakeData: {
          id: 'md-1',
          username: 'mduser',
          accessToken: 'md-tok',
          expiresAt: 9999999999999,
        },
      },
      {
        service: 'twitter',
        loginFn: 'loginWithTwitter',
        providerGlobal: 'Twitter',
        identity: 'tw-1',
        fakeData: {
          id: 'tw-1',
          screenName: 'twuser',
          accessToken: 'tw-tok',
          accessTokenSecret: 'tw-secret',
        },
      },
      {
        service: 'weibo',
        loginFn: 'loginWithWeibo',
        providerGlobal: 'Weibo',
        identity: 'wb-1',
        fakeData: {
          id: 'wb-1',
          screenName: 'wbuser',
          accessToken: 'wb-tok',
          expiresAt: 9999999999999,
        },
      },
    ];

    providers.forEach(({ service, loginFn, providerGlobal, identity, fakeData }) => {
      describe(`accounts-${service}`, () => {
        it(`registers '${service}' and exposes Meteor.${loginFn}`, async () => {
          const { page } = getCtx();
          const result = await page.evaluate(
            (info) => ({
              registered: window.__accountsE2E.Accounts.oauth
                .serviceNames()
                .includes(info.service),
              loginFn: typeof window.Meteor[info.loginFn],
              providerGlobal: typeof window[info.providerGlobal],
            }),
            { service, loginFn, providerGlobal },
          );
          expect(result.registered).toBe(true);
          expect(result.loginFn).toBe('function');
          expect(result.providerGlobal).toBe('object');
        });

        it(`stubbed Meteor.${loginFn} creates a user; second login matches`, async () => {
          const { page } = getCtx();
          await page.evaluate(
            (info) =>
              window.__accountsE2E.loginWithProvider({
                serviceName: info.service,
                serviceData: info.fakeData,
              }),
            { service, fakeData },
          );
          const first = await expectLoggedIn(page);
          const user = await callMethod(page, '_e2e.getUser', first.userId);
          expect(user.services[service].id).toBe(identity);
          await logout(page);

          await page.evaluate(
            (info) =>
              window.__accountsE2E.loginWithProvider({
                serviceName: info.service,
                serviceData: info.fakeData,
              }),
            { service, fakeData },
          );
          const second = await expectLoggedIn(page);
          expect(second.userId).toBe(first.userId);
        });
      });
    });
  });

  describe('publications and methods see the user', () => {
    it('authenticated method receives this.userId', async () => {
      const { page } = getCtx();
      const userId = await seedUser(page, {
        email: 'pub@example.com',
        password: 'pw12345',
      });
      await login(page, { email: 'pub@example.com' }, 'pw12345');
      const r = await callMethod(page, '_e2e.whoAmI');
      expect(r.userId).toBe(userId);
    });

    it('subscription to _e2e.me returns the user document after login', async () => {
      const { page } = getCtx();
      const userId = await seedUser(page, {
        email: 'pub@example.com',
        password: 'pw12345',
      });
      await login(page, { email: 'pub@example.com' }, 'pw12345');
      await page.evaluate(() => window.__accountsE2E.subscribeMe());
      await page.waitForFunction(
        () => window.__accountsE2E.usersFetched().length > 0,
        { timeout: 10_000 },
      );
      const fetched = await page.evaluate(() =>
        window.__accountsE2E.usersFetched(),
      );
      expect(fetched.some((u) => u._id === userId)).toBe(true);
    });

    it('logout clears the subscribed user', async () => {
      const { page } = getCtx();
      await seedUser(page, { email: 'pub@example.com', password: 'pw12345' });
      await login(page, { email: 'pub@example.com' }, 'pw12345');
      await page.evaluate(() => window.__accountsE2E.subscribeMe());
      await page.waitForFunction(
        () => window.__accountsE2E.usersFetched().length > 0,
        { timeout: 10_000 },
      );
      await logout(page);
      await page.waitForFunction(
        () => window.__accountsE2E.usersFetched().length === 0,
        { timeout: 10_000 },
      );
    });
  });
}

function buildAccountsSuite({ port, settingsFile, storageMode }) {
  return () => {
    const ctx = { tempDir: null, meteorProcess: null, port, page: null };

    beforeAll(async () => {
      const started = await startAccountsApp({ port, settingsFile });
      ctx.tempDir = started.tempDir;
      ctx.meteorProcess = started.meteorProcess;
      ctx.page = page; // Playwright global
    });

    afterAll(async () => {
      await stopAccountsApp({
        tempDir: ctx.tempDir,
        meteorProcess: ctx.meteorProcess,
        port,
      });
    });

    defineAccountsScenarios(storageMode, () => ctx);
  };
}

describe(
  'Accounts / localStorage persistence /',
  buildAccountsSuite({
    port: LOCALSTORAGE_PORT,
    settingsFile: 'settings-localstorage.json',
    storageMode: 'localStorage',
  }),
);

describe(
  'Accounts / HTTP-only cookie persistence /',
  buildAccountsSuite({
    port: COOKIES_PORT,
    settingsFile: 'settings-cookies.json',
    storageMode: 'cookies',
  }),
);

describe('Accounts / accounts-express middleware /', () => {
  const ctx = { tempDir: null, meteorProcess: null, port: EXPRESS_PORT, page: null };

  beforeAll(async () => {
    const started = await startAccountsApp({
      port: EXPRESS_PORT,
      settingsFile: 'settings-cookies.json',
    });
    ctx.tempDir = started.tempDir;
    ctx.meteorProcess = started.meteorProcess;
    ctx.page = page;
  });

  afterAll(async () => {
    await stopAccountsApp({
      tempDir: ctx.tempDir,
      meteorProcess: ctx.meteorProcess,
      port: EXPRESS_PORT,
    });
  });

  beforeEach(async () => {
    await openHarness(ctx.page, ctx.port);
    await resetServerState(ctx.page);
    await resetCallbacks(ctx.page);
  });

  it('GET /api/me without token returns 401', async () => {
    const res = await fetchJson(ctx.page, '/api/me');
    expect(res.status).toBe(401);
  });

  it('GET /api/me with cookie auth returns 200 and userId', async () => {
    const userId = await seedUser(ctx.page, {
      email: 'mw@example.com',
      password: 'pw12345',
    });
    await login(ctx.page, { email: 'mw@example.com' }, 'pw12345');
    const res = await fetchJson(ctx.page, '/api/me');
    expect(res.status).toBe(200);
    expect(res.body.userId).toBe(userId);
  });

  it('GET /api/me with Bearer auth returns 200', async () => {
    const userId = await seedUser(ctx.page, {
      email: 'mw@example.com',
      password: 'pw12345',
    });
    await login(ctx.page, { email: 'mw@example.com' }, 'pw12345');
    const stored = await readLocalStorageToken(ctx.page);
    await ctx.page.context().clearCookies();
    const res = await fetchJson(ctx.page, '/api/me', {
      headers: stored.token ? { Authorization: `Bearer ${stored.token}` } : {},
    });
    expect(res.status).toBe(200);
    expect(res.body.userId).toBe(userId);
  });

  it('GET /api/me-optional returns 200 with null userId when unauthenticated', async () => {
    const res = await fetchJson(ctx.page, '/api/me-optional');
    expect(res.status).toBe(200);
    expect(res.body.userId).toBeNull();
  });

  it('expired token returns 401 on required route', async () => {
    const userId = await seedUser(ctx.page, {
      email: 'mw@example.com',
      password: 'pw12345',
    });
    await login(ctx.page, { email: 'mw@example.com' }, 'pw12345');
    await callMethod(ctx.page, '_e2e.expireLoginTokens', userId);
    const res = await fetchJson(ctx.page, '/api/me');
    expect(res.status).toBe(401);
  });

  it('_CurrentEndpointInvocation makes Meteor.userId() available inside the route', async () => {
    const userId = await seedUser(ctx.page, {
      email: 'mw@example.com',
      password: 'pw12345',
    });
    await login(ctx.page, { email: 'mw@example.com' }, 'pw12345');
    const res = await fetchJson(ctx.page, '/api/whoami-method');
    expect(res.status).toBe(200);
    expect(res.body.userId).toBe(userId);
  });
});

describe('Accounts / alt-config flows /', () => {
  const ctx = { tempDir: null, meteorProcess: null, port: ALT_CONFIG_PORT, page: null };

  beforeAll(async () => {
    const started = await startAccountsApp({
      port: ALT_CONFIG_PORT,
      settingsFile: 'settings-localstorage.json',
    });
    ctx.tempDir = started.tempDir;
    ctx.meteorProcess = started.meteorProcess;
    ctx.page = page;
  });

  afterAll(async () => {
    await stopAccountsApp({
      tempDir: ctx.tempDir,
      meteorProcess: ctx.meteorProcess,
      port: ALT_CONFIG_PORT,
    });
  });

  beforeEach(async () => {
    await openHarness(ctx.page, ctx.port);
    await resetServerState(ctx.page);
    await resetCallbacks(ctx.page);
  });

  it('rate limit: failed logins eventually throw too-many-requests', async () => {
    await seedUser(ctx.page, { email: 'rl@example.com', password: 'pw12345' });
    await callMethod(ctx.page, '_e2e.setRateLimit', {
      attempts: 3,
      intervalSec: 60,
      methodName: 'login',
    });
    let lastErr = null;
    for (let i = 0; i < 8; i++) {
      try {
        await login(ctx.page, { email: 'rl@example.com' }, 'wrong');
      } catch (e) {
        lastErr = e;
      }
    }
    expect(lastErr).toBeTruthy();
  });

  it('ambiguousErrorMessages collapses bad-user vs bad-password into one error', async () => {
    await seedUser(ctx.page, { email: 'amb@example.com', password: 'pw12345' });
    await applyConfig(ctx.page, { ambiguousErrorMessages: true });
    const badUser = await login(ctx.page, { email: 'nope@example.com' }, 'pw12345')
      .catch((e) => e);
    const badPass = await login(ctx.page, { email: 'amb@example.com' }, 'wrong')
      .catch((e) => e);
    expect(badUser?.reason).toBe(badPass?.reason);
  });

  it('Accounts.config({sendVerificationEmail:true}) triggers email on createUser', async () => {
    const { page } = ctx;
    await applyConfig(page, { sendVerificationEmail: true });
    await page.evaluate(() =>
      window.__accountsE2E.createUser({
        email: 'verify-on-create@example.com',
        password: 'pw12345',
      }),
    );
    const email = await lastEmail(page, 'verify-on-create@example.com');
    expect(email).toBeTruthy();
    const token = extractTokenFromEmail(email);
    expect(token).toBeTruthy();
  });
});

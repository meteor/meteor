const { chromium } = require('playwright');

async function run() {
  const session = process.env.OAUTH_TEST_GITHUB_SESSION;
  delete process.env.OAUTH_TEST_GITHUB_SESSION;
  const username = process.env.OAUTH_TEST_LOGIN;
  if (!session || !username) throw new Error('Missing test identity');

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.addCookies([{
      url: 'https://github.com', name: 'user_session', value: session,
      secure: true, httpOnly: true, sameSite: 'Lax',
    }]);
    const page = await context.newPage();
    await page.goto('http://localhost:3000');
    for (let attempt = 0; attempt < 2; attempt++) {
      const popupReady = page.waitForEvent('popup');
      await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
      const popup = await popupReady;
      // The dedicated test account must already have approved this OAuth App.
      if (!popup.isClosed()) await popup.waitForEvent('close', { timeout: 60000 });
      await page.getByRole('button', { name: 'Verify GitHub session' }).click();
      await page.getByText('Verified GitHub user ' + username, { exact: true }).waitFor();
      await page.reload();
      await page.getByRole('button', { name: 'Log out' }).click();
      await page.getByText('signed out', { exact: true }).waitFor();
    }
  } finally {
    await browser.close();
  }
}

run().catch(() => {
  // Browser errors may include a provider URL or callback query.
  console.error('GitHub OAuth verification failed. Check the sandbox configuration and test session.');
  process.exitCode = 1;
});

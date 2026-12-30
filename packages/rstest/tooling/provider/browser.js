const path = require("node:path");
const { createRequire } = require("node:module");

function loadAppPlaywright(appDir) {
  const projectRequire = createRequire(path.join(appDir, "package.json"));
  let playwrightPath;
  try {
    playwrightPath = projectRequire.resolve("playwright");
  } catch {
    const error = new Error(
      "[Meteor Rstest] Client tests require project-owned Playwright. " +
        "Run meteor npm install --save-dev playwright, then " +
        "npx playwright install chromium.",
    );
    error.code = "METEOR_RSTEST_OPTIONAL_DEPENDENCY_MISSING";
    throw error;
  }
  return projectRequire(playwrightPath);
}

class RstestBrowser {
  constructor({
    appDir,
    url,
    browser = "chromium",
    headless = true,
    loadPlaywright = loadAppPlaywright,
    log = (message) => console.log(message),
    startupTimeoutMs = 60_000,
    token,
  }) {
    this.appDir = appDir;
    this.url = url;
    this.browserName = browser;
    this.headless = headless;
    this.loadPlaywright = loadPlaywright;
    this.log = log;
    this.startupTimeoutMs = startupTimeoutMs;
    this.token = token;
    this.browser = null;
    this.context = null;
  }

  async start() {
    if (this.browser) throw new Error("[Meteor Rstest] Client browser is already running.");
    const playwright = this.loadPlaywright(this.appDir);
    const browserType = playwright[this.browserName];
    if (!browserType) {
      throw new Error(
        `[Meteor Rstest] Unsupported client browser "${this.browserName}". ` +
          "Expected chromium, firefox, or webkit.",
      );
    }

    this.browser = await browserType.launch({ headless: this.headless });
    this.context = await this.browser.newContext();
    await this.context.addInitScript((token) => {
      if (globalThis.top !== globalThis) return;
      Object.defineProperty(globalThis, "__METEOR_RSTEST_TOKEN__", {
        value: token,
        configurable: false,
        enumerable: false,
        writable: false,
      });
    }, this.token);
    const page = await this.context.newPage();
    // DOMContentLoaded alone can succeed after a fatal client import error.
    // Wait for the Meteor runtime, without timing the tests themselves.
    let finishStartup;
    const startup = new Promise((resolve) => {
      finishStartup = resolve;
    });
    await page.exposeFunction("__METEOR_RSTEST_READY__", () => finishStartup());
    page.on("console", (message) => {
      this.log(`[Meteor Rstest client] ${message.text()}`);
    });
    page.on("pageerror", (error) => {
      this.log(`[Meteor Rstest client] ${error.stack || error.message || error}`);
      finishStartup(error);
    });
    await page.goto(this.url, { waitUntil: "domcontentloaded" });
    const timeout = setTimeout(
      () =>
        finishStartup(
          new Error(
            `[Meteor Rstest] Client runtime did not start within ${this.startupTimeoutMs}ms. ` +
              "Check the browser console and the Rspack client entry.",
          ),
        ),
      this.startupTimeoutMs,
    );
    const error = await startup;
    clearTimeout(timeout);
    if (error) throw error;
  }

  async stop() {
    if (!this.browser) return;
    const context = this.context;
    const browser = this.browser;
    this.context = null;
    this.browser = null;
    if (context) await context.close();
    await browser.close();
  }
}

module.exports = { RstestBrowser, loadAppPlaywright };

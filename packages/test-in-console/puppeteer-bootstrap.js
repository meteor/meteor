const DRIVER_PACKAGE = "test-in-console";
const DRIVER_SCRIPT = `/packages/${DRIVER_PACKAGE}.js`;

// Address changes arrive in bursts, so a reload is often interrupted as well.
const MAX_NAVIGATIONS = 5;

// A network change can cancel initial scripts while DOMContentLoaded still
// succeeds. Reload only while no run can have started, never rerun a suite.
async function loadTestPage(page, url, log = console.log) {
  for (let navigation = 1; ; navigation++) {
    let failedRequest;
    let driverRequestFailed = false;
    const onRequestFailed = (request) => {
      if (
        request.failure()?.errorText === "net::ERR_NETWORK_CHANGED" &&
        ["document", "script"].includes(request.resourceType()) &&
        new URL(request.url()).origin === new URL(url).origin
      ) {
        failedRequest = request.url();
        driverRequestFailed ||= new URL(failedRequest).pathname.endsWith(DRIVER_SCRIPT);
      }
    };
    page.on("requestfailed", onRequestFailed);

    let navigationError;
    try {
      await page.goto(url, { timeout: 90000, waitUntil: "domcontentloaded" });
    } catch (error) {
      navigationError = error;
    } finally {
      page.off("requestfailed", onRequestFailed);
    }

    // Do not classify arbitrary console messages, script exceptions, or test
    // failures as infrastructure errors. Require Chrome's request failure.
    if (!failedRequest) {
      if (navigationError) throw navigationError;
      return;
    }
    if (navigationError && !navigationError.message.includes("net::ERR_NETWORK_CHANGED")) {
      throw navigationError;
    }

    // This runs before the suite's stall timer. A blocked renderer must fail
    // closed rather than leave this safety check pending indefinitely.
    let timer;
    let loaded;
    try {
      loaded = await Promise.race([
        page.evaluate(
          (driverPackage) => ({
            runtime:
              typeof __Tinytest !== "undefined" ||
              typeof TEST_STATUS !== "undefined" ||
              typeof DONE !== "undefined",
            driver: typeof Package !== "undefined" && driverPackage in Package,
          }),
          DRIVER_PACKAGE,
        ),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Test runtime initialization check timed out after 5000ms")),
            5000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    // Only the driver package starts a run, and a script whose request failed
    // never runs in this document.
    const driverMissing = driverRequestFailed && !loaded.driver;
    if (loaded.runtime && !driverMissing) {
      throw new Error(
        `net::ERR_NETWORK_CHANGED loading ${failedRequest}; test runtime already initialized, refusing to rerun tests`,
      );
    }
    if (navigation === MAX_NAVIGATIONS) {
      throw new Error(
        `net::ERR_NETWORK_CHANGED loading ${failedRequest} on each of ${MAX_NAVIGATIONS} navigations`,
      );
    }
    log(
      `net::ERR_NETWORK_CHANGED loading ${failedRequest} before the test ${loaded.runtime ? "driver" : "runtime"} loaded; retrying navigation`,
    );
  }
}

module.exports = { loadTestPage };

const { finished } = require("node:stream/promises");

// Claim the result immediately to reject replays, but let WebApp finish the
// response (including asynchronous compression) before the host can exit.
function afterResponse(response, result) {
  const delivery = finished(response, {
    cleanup: true,
    signal: AbortSignal.timeout(30000),
  }).then(() => result);
  // A disconnect can precede the first wait, or belong to a rejected replay.
  delivery.catch(() => {});
  return delivery;
}

module.exports = { afterResponse };

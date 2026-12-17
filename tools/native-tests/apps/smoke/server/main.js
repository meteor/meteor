import { Meteor } from "meteor/meteor";
import { WebApp } from "meteor/webapp";

const SERVER_VERSION = "Native server version initial";

WebApp.handlers.use("/__native-smoke/version", (_req, res) => {
  res.writeHead(200, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify({ serverVersion: SERVER_VERSION }));
});

Meteor.publish("nativePing", function () {
  this.ready();
});

Meteor.methods({
  nativeEcho(value) {
    return {
      ok: value === "ping",
      echo: value,
      serverVersion: SERVER_VERSION,
    };
  },
});

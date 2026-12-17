"use strict";

const { EventEmitter } = require("node:events");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const vm = require("node:vm");

function startServer(serverFile) {
  const requireFromServer = createRequire(serverFile);
  let handler;
  let clientKey;
  const serverExports = {};
  const reads = [];

  vm.runInNewContext(readFileSync(serverFile, "utf8"), {
    Buffer,
    exports: serverExports,
    Math,
    console: { error() {} },
    dynamicImportInfo: {
      "web.browser": { dynamicRoot: "/app/web.browser/dynamic" },
      server: { dynamicRoot: "/app/server/dynamic" },
    },
    Package: {
      webapp: {
        WebAppInternals: {
          meteorInternalHandlers: { use(url, fn) { handler = fn; } },
        },
        WebApp: { categorizeRequest: () => ({ arch: "web.browser" }) },
      },
    },
    require(name) {
      switch (name) {
        case "fs":
          return { readFileSync(file) {
            reads.push(file);
            return file;
          } };
        case "./client.js":
          return { setSecretKey(key) { clientKey = key; } };
        case "./security.js":
          return {};
        case "meteor/meteor":
          return { Meteor: { startup: fn => fn(), isDevelopment: true } };
        case "meteor/inter-process-messaging":
          return { onMessage() {} };
        default:
          return requireFromServer(name);
      }
    },
  });

  function post(tree, query) {
    return new Promise(resolve => {
      const request = Object.assign(new EventEmitter(), {
        method: "POST",
        headers: {},
        query,
      });
      const response = {
        setHeader() {},
        writeHead(status) {
          this.status = status;
          this.headersSent = true;
        },
        end(body) {
          this.writableEnded = true;
          resolve({
            status: this.status,
            body: body && JSON.parse(body),
          });
        },
      };
      handler(request, response);
      request.emit("data", Buffer.from(JSON.stringify(tree)));
      request.emit("end");
    });
  }

  return { key: clientKey, post, reads, onBeforeFetch: serverExports.onBeforeFetch };
}

module.exports = { startServer };

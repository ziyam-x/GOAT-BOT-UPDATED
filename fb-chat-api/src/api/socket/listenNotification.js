"use strict";
// listenNotification.js - Facebook notifications over the realtime stream.
//   const n = api.listenNotification();
//   n.start((err, notif) => { ... });   n.stop();

const log = require("../../../func/logAdapter");
const listenRealtime = require("./listenRealtime");

module.exports = function (defaultFuncs, api, ctx) {
  const createRealtimeListener = listenRealtime(defaultFuncs, api, ctx);

  return function listenNotification() {
    let realtimeEmitter = null;
    return {
      start: function (callback) {
        if (realtimeEmitter) {
          log.warn("listenNotification", "Already started; ignoring duplicate start().");
          return realtimeEmitter;
        }
        log.info("listenNotification", "Using the WebSocket realtime stream for notifications.");
        realtimeEmitter = createRealtimeListener(function (err, data) {
          if (typeof callback === "function") callback(err, data);
        });
        realtimeEmitter.once("stopped", function () { realtimeEmitter = null; });
        return realtimeEmitter;
      },
      stop: function () {
        if (realtimeEmitter) {
          realtimeEmitter.stop();
          realtimeEmitter = null;
        }
      }
    };
  };
};

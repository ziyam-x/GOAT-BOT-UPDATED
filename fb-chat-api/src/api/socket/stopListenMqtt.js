"use strict";
// stopListenMqtt.js - Stop the MQTT listener gracefully.
// Delegates to api.stopListening so timers, listeners, pending tasks, the
// heartbeat and reconnect state are all cleaned up in one place. Falls back to
// a direct, safe client shutdown if the listener was never started through
// api.listenMqtt. Returns a Promise (and also accepts a callback).

const log = require("../../../func/logAdapter");

module.exports = function (defaultFuncs, api, ctx) {
  return function stopListenMqtt(callback) {
    const done = typeof callback === "function" ? callback : function () { };

    if (typeof api.stopListening === "function") {
      return new Promise(function (resolve) {
        api.stopListening(function () {
          if (ctx._realtimeEmitter) { try { ctx._realtimeEmitter.stop(); } catch (_) { /* ignore */ } }
          done();
          resolve();
        });
      });
    }

    return new Promise(function (resolve, reject) {
      const client = ctx.mqttClient;
      if (!client) {
        const err = new Error("Not connected to MQTT");
        done(err);
        return reject(err);
      }
      log.info("stopListenMqtt", "Stopping...");
      ctx._ending = true;
      try {
        ["/webrtc", "/rtc_multi", "/onevc"].forEach(function (t) { client.unsubscribe(t); });
        client.publish("/browser_close", "{}");
      } catch (_) { /* best effort */ }
      client.end(false, function () {
        try { client.removeAllListeners(); } catch (_) { /* ignore */ }
        ctx.mqttClient = undefined;
        ctx._ending = false;
        if (ctx.tasks && typeof ctx.tasks.clear === "function") ctx.tasks.clear();
        log.info("stopListenMqtt", "Stopped");
        done();
        resolve();
      });
    });
  };
};

"use strict";
// changeBlockedStatusMqtt.js - Block/unblock a user over LightSpeed (MQTT)
//   api.changeBlockedStatusMqtt(userID, status, type, [callback])
//   status: true = block, false = unblock
//   type:   "messenger" (block in Messenger only) | "facebook" (block on Facebook)

const utils = require("../../utils/nexusCompat");
const log = require("../../../func/logAdapter");

module.exports = function (defaultFuncs, api, ctx) {
  const publishLsTask = require("../socket/lsTask.js")(defaultFuncs, api, ctx);

  return function changeBlockedStatusMqtt(userID, status, type, callback) {
    let resolveFunc;
    let rejectFunc;
    const returnPromise = new Promise(function (resolve, reject) {
      resolveFunc = resolve;
      rejectFunc = reject;
    });
    if (typeof type === "function") {
      callback = type;
      type = "messenger";
    }
    if (typeof callback !== "function") {
      callback = function (err, data) {
        if (err) return rejectFunc(err);
        resolveFunc(data);
      };
    }

    if (userID === undefined || userID === null || userID === "") {
      callback(new Error("changeBlockedStatusMqtt: userID is required"));
      return returnPromise;
    }
    let userBlockAction;
    switch (type || "messenger") {
      case "messenger":
        userBlockAction = status ? 1 : 0;
        break;
      case "facebook":
        userBlockAction = status ? 3 : 2;
        break;
      default:
        callback(new Error('changeBlockedStatusMqtt: type must be "messenger" or "facebook"'));
        return returnPromise;
    }
    if (!ctx.mqttClient || !ctx.mqttClient.connected) {
      callback(new Error("Not connected to MQTT"));
      return returnPromise;
    }

    publishLsTask({
      taskType: "block_user",
      versionId: "25393437286970779",
      tasks: [{
        failure_count: null,
        label: "334",
        payload: JSON.stringify({
          blockee_id: String(userID),
          request_id: utils.getGUID(),
          user_block_action: userBlockAction
        }),
        queue_name: "native_sync_block",
        task_id: ++ctx.wsTaskNumber
      }]
    })
      .then(function () {
        callback(null, { userID: String(userID), blocked: !!status, type: type || "messenger" });
      })
      .catch(function (err) {
        log.error("changeBlockedStatusMqtt", err && err.error ? err.error : err);
        callback(err);
      });

    return returnPromise;
  };
};

"use strict";
// shareLink.js - Share a link (with optional text) in a thread over LightSpeed

const utils = require("../../utils/nexusCompat");
const log = require("../../../func/logAdapter");

module.exports = function (defaultFuncs, api, ctx) {
  const publishLsTask = require("../socket/lsTask.js")(defaultFuncs, api, ctx);
  const getLsVersionId = require("../socket/getLsVersionId.js")(defaultFuncs, api, ctx);

  return function shareLink(text, url, threadID, callback) {
    let resolveFunc;
    let rejectFunc;
    const returnPromise = new Promise(function (resolve, reject) {
      resolveFunc = resolve;
      rejectFunc = reject;
    });
    if (typeof callback !== "function") {
      callback = function (err, data) {
        if (err) return rejectFunc(err);
        resolveFunc(data);
      };
    }

    if (utils.getType(threadID) !== "String" && utils.getType(threadID) !== "Number") {
      callback({ error: "shareLink: threadID must be a string or number." });
      return returnPromise;
    }
    if (!url || utils.getType(url) !== "String") {
      callback({ error: "shareLink: url must be a non-empty string." });
      return returnPromise;
    }

    const tid = String(threadID);
    getLsVersionId()
      .then(function (versionId) {
        return publishLsTask({
          taskType: "send_message_mqtt",
          versionId: versionId,
          tasks: [{
            label: "46",
            payload: JSON.stringify({
              otid: utils.generateOfflineThreadingID(),
              source: 524289,
              sync_group: 1,
              send_type: 6,
              mark_thread_read: 0,
              url: url,
              text: text || "",
              thread_id: tid,
              initiating_source: 0
            }),
            queue_name: tid,
            task_id: ++ctx.wsTaskNumber,
            failure_count: null
          }]
        });
      })
      .then(function (res) {
        callback(null, { threadID: res && res.threadID ? String(res.threadID) : tid, messageID: res && res.messageID ? String(res.messageID) : null });
      })
      .catch(function (err) {
        log.error("shareLink", err && err.error ? err.error : err);
        callback(err);
      });

    return returnPromise;
  };
};

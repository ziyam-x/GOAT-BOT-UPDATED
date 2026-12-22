/**
 * ===========================================================
 * Nexus-fCA CTA buttons API.
 * Nexus-fCA 4.1.0.
 * Sends CTA/button-style message over MQTT (label 46 task).
 * Usage: api.sendButtons(rearrangedCtaId, text, threadID, [replyToMessageID], callback)
 * ===========================================================
 */
"use strict";

var log = require("../../../func/logAdapter");

const { generateOfflineThreadingID } = require("../../utils/nexusCompat");

const SHUFFLE_SEED = 42;

function generateShufflePattern(length) {
  const pattern = Array.from({ length }, (_, i) => i);
  let seed = SHUFFLE_SEED;
  for (let i = length - 1; i > 0; i--) {
    seed = (seed * 9301 + 49297) % 233280;
    const j = Math.floor((seed / 233280) * (i + 1));
    [pattern[i], pattern[j]] = [pattern[j], pattern[i]];
  }
  return pattern;
}

function generateReversePattern(shufflePattern) {
  const reversePattern = new Array(shufflePattern.length);
  for (let i = 0; i < shufflePattern.length; i++) {
    reversePattern[shufflePattern[i]] = i;
  }
  return reversePattern;
}

function unrearrange(rearrangedId) {
  try {
    if (!rearrangedId || typeof rearrangedId !== "string") {
      log.error("Unrearrange: Invalid input");
      return null;
    }
    const pattern = generateShufflePattern(rearrangedId.length);
    const reversePattern = generateReversePattern(pattern);
    const original = new Array(rearrangedId.length);
    for (let i = 0; i < rearrangedId.length; i++) {
      original[reversePattern[i]] = rearrangedId[i];
    }
    return original.join("");
  } catch (err) {
    log.error("Unrearrange error:", err.message);
    return null;
  }
}

module.exports = function (defaultFuncs, api, ctx) {
  const publishLsTask = require("../socket/lsTask.js")(defaultFuncs, api, ctx);

  return function sendButtons(call_to_actions, text, threadID, messageID, callback) {
    let resolveFunc = () => {};
    let rejectFunc = () => {};
    const returnPromise = new Promise(function (resolve, reject) {
      resolveFunc = resolve;
      rejectFunc = reject;
    });

    // Allow sendButtons(cta, text, threadID, callback)
    if (typeof messageID === "function") {
      callback = messageID;
      messageID = undefined;
    }
    if (typeof callback !== "function") {
      callback = function (err, data) {
        if (err) return rejectFunc(err);
        resolveFunc(data);
      };
    }

    if (!ctx.mqttClient || !ctx.mqttClient.connected) {
      callback(new Error("Not connected to MQTT"));
      return returnPromise;
    }
    if (threadID === undefined || threadID === null || threadID === "") {
      callback(new Error("sendButtons: threadID is required"));
      return returnPromise;
    }

    const cta_id = unrearrange(call_to_actions);
    if (!cta_id) {
      callback(new Error("Failed to unrearrange call_to_actions id"));
      return returnPromise;
    }

    const taskPayload = {
      thread_id: String(threadID),
      otid: String(generateOfflineThreadingID()),
      source: 65544,
      send_type: 5,
      sync_group: 1,
      forwarded_msg_id: cta_id,
      strip_forwarded_msg_caption: 1,
      skip_url_preview_gen: 0,
      text: text || "",
      initiating_source: 1
    };
    if (messageID !== undefined && messageID !== null) {
      taskPayload.reply_metadata = {
        reply_source_id: String(messageID),
        reply_source_type: 1,
        reply_type: 0
      };
    }

    publishLsTask({
      taskType: "call_to_actions",
      versionId: "24180904141611263",
      dataTraceId: null,
      tasks: [{
        failure_count: null,
        label: "46",
        payload: JSON.stringify(taskPayload),
        queue_name: String(threadID),
        task_id: ++ctx.wsTaskNumber
      }]
    })
      .then(function () {
        callback(null, { messageID: cta_id, senderID: ctx.userID, threadID: String(threadID), action: "cta_buttons" });
      })
      .catch(function (err) {
        log.error("sendButtons", err && err.error ? err.error : err);
        callback(err);
      });

    return returnPromise;
  };
};

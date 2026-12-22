"use strict";

// fca-nx port by xalman. Adapted from metachat (MIT) plugins/bumpMessage.js.
//
// A bump is a reply to the target message with reply_type 1 (BUMP).
// MQTT only: OldMessage drops reply_metadata, so there is no fallback.
// The target's text is NOT fetched; pass { body } to resend it, otherwise the
// text from bumpMessage.json is used (empty by default).

const fs = require("fs");
const path = require("path");
const makeLs = require("../../utils/lsRequest");
const utils = require("../../utils/utils");
const { waitTurn } = require("../../utils/sendThrottle");

const CONFIG_PATH = path.join(__dirname, "bumpMessage.json");
const DEFAULT_CONFIG = { enabled: true, text: "", selftext: "", notify: true };

function readConfig() {
  try {
    return Object.assign({}, DEFAULT_CONFIG, JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")));
  } catch (_) {
    return Object.assign({}, DEFAULT_CONFIG);
  }
}

function writeConfig(data) {
  const merged = Object.assign({}, DEFAULT_CONFIG, data || {});
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2) + "\n");
  return merged;
}

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  async function send(messageID, threadID, options) {
    if (!messageID) throw new Error("bumpMessage: messageID is required");
    if (!threadID) throw new Error("bumpMessage: threadID is required");

    let text = options.body != null ? options.body : options.text != null ? options.text : readConfig().text;
    text = text == null ? "" : String(text);
    const tid = String(threadID);
    const markRead = Boolean(ctx.globalOptions && ctx.globalOptions.autoMarkRead);

    const payload = {
      thread_id: tid,
      otid: utils.generateOfflineThreadingID(),
      source: 2097153,
      send_type: 1,
      sync_group: 1,
      mark_thread_read: markRead ? 1 : 0,
      text: text === "" ? null : text,
      initiating_source: 0,
      skip_url_preview_gen: 0,
      text_has_links: /(https?:\/\/|www\.|t\.me\/|fb\.me\/|facebook\.com\/)/i.test(text) ? 1 : 0,
      multitab_env: 0,
      metadata_dataclass: JSON.stringify({ media_accessibility_metadata: { alt_text: null } }),
      reply_metadata: { reply_source_id: String(messageID), reply_source_type: 1, reply_type: 1 }
    };

    const tasks = [{ label: "46", payload: payload, queue_name: tid, task_id: 400 }];
    if (markRead) {
      tasks.push({
        label: "21",
        payload: { thread_id: tid, last_read_watermark_ts: Date.now(), sync_group: 1 },
        queue_name: tid,
        task_id: 401
      });
    }

    await waitTurn();
    const res = await ls(tasks, { versionId: "24804310205905615" });
    return { threadID: res.threadID || tid, messageID: res.messageID, acked: res.acked };
  }

  function bumpMessage(messageID, threadID, options, callback) {
    if (typeof options === "function") {
      callback = options;
      options = {};
    }
    const promise = send(messageID, threadID, options || {});
    if (typeof callback !== "function") return promise;
    return promise.then(function (info) { callback(null, info); }, function (err) { callback(err); });
  }

  bumpMessage.getConfig = readConfig;
  bumpMessage.setConfig = writeConfig;
  bumpMessage.getDefaults = function () { return Object.assign({}, DEFAULT_CONFIG); };

  return bumpMessage;
};

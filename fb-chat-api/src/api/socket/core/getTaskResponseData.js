"use strict";
/**
 * Maps /ls_resp task types to a normalized response shape.
 *
 * Message-bearing tasks (send_message_mqtt, set_message_reaction, edit_message,
 * unsend_message) extract ids from the ack. "Generic" tasks (mute, rename,
 * poll vote, ...) have no ids to extract: receiving the /ls_resp for our
 * request_id is itself the success signal, so the raw payload is passed through.
 */

// Walk an ack for optimistic-message ids. First-time DMs and message-request
// threads embed ids inside replaceOptimisticMessage / insertMessage ops rather
// than at the fixed positions of the primary ack shape.
function walkOptimisticMessageIds(node) {
  const out = { messageID: null, threadID: null };
  if (!node || typeof node !== "object") return out;
  const visit = (child) => {
    if (out.messageID != null && out.threadID != null) return;
    if (Array.isArray(child) && child[0] === 5 && typeof child[1] === "string") {
      if (/optimisticmessage|insertmessage/i.test(child[1])) {
        if (child[3] != null && (typeof child[3] === "string" || typeof child[3] === "number")) {
          if (out.messageID == null) out.messageID = String(child[3]);
        } else if (child[2] && typeof child[2] === "object") {
          const cand = child[2].message_id || child[2].id || child[2].mid;
          if (cand != null && out.messageID == null) out.messageID = String(cand);
        }
      } else if (child[1] === "writeCTAIdToThreadsTable" && Array.isArray(child[2]) && child[2][0] === 19) {
        if (out.threadID == null) out.threadID = String(child[2][1]);
      }
    }
    if (child && typeof child === "object") {
      const values = Array.isArray(child) ? child : Object.keys(child).map((k) => child[k]);
      for (const v of values) visit(v);
    }
  };
  const values = Array.isArray(node) ? node : Object.keys(node).map((k) => node[k]);
  for (const v of values) visit(v);
  return out;
}

const GENERIC_LS_ACK_TYPES = new Set([
  "delete_message",
  "change_nickname",
  "add_participants",
  "change_admin_status",
  "change_thread_image",
  "create_poll",
  "change_thread_emoji",
  "mute_thread",
  "rename_thread",
  "remove_participant",
  "create_group",
  "accept_message_request",
  "update_poll",
  "block_user",
  "send_music",
  "call_to_actions",
  "generic_ls_task"
]);

function getTaskResponseData(taskType, payload) {
  try {
    switch (taskType) {
      case "send_message_mqtt": {
        let threadID = null;
        let messageID = null;
        let rawStep = null;
        try {
          threadID = payload.step[1][2][2][1][2];
          messageID = payload.step[1][2][2][1][3];
          rawStep = payload.step[1][2];
        } catch (_) { /* fall through to tolerant walk */ }
        if (messageID == null || threadID == null) {
          const walked = walkOptimisticMessageIds(payload);
          if (messageID == null && walked.messageID != null) messageID = walked.messageID;
          if (threadID == null && walked.threadID != null) threadID = walked.threadID;
        }
        if (messageID == null && threadID == null) return null;
        return { type: taskType, threadID, messageID, payload: rawStep };
      }
      case "set_message_reaction":
        return { mid: payload.step[1][2][2][1][4] };
      case "edit_message":
        return { mid: payload.step[1][2][2][1][2] };
      case "unsend_message": {
        // Receiving the ack at all means the task was processed.
        let messageID = null;
        let body = null;
        try {
          messageID = payload.step[1][2][2][1][2];
          body = payload.step[1][2][2][1][4];
        } catch (_) { /* optional */ }
        if (messageID == null) messageID = walkOptimisticMessageIds(payload).messageID;
        return {
          ack: true,
          messageID: messageID == null ? null : String(messageID),
          body: body == null ? null : String(body),
          raw: payload
        };
      }
      default:
        if (GENERIC_LS_ACK_TYPES.has(taskType)) return { ack: true, raw: payload };
        return null;
    }
  } catch (e) {
    return null;
  }
}

module.exports = getTaskResponseData;
module.exports.walkOptimisticMessageIds = walkOptimisticMessageIds;

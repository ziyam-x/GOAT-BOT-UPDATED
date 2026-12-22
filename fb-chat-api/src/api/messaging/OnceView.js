"use strict";

// View-once media: detect, cache, show. fca-nx port by xalman, adapted from
// metachat (MIT) plugins/OnceView.js with every E2EE path removed.
//
// Detection only works when the incoming event already carries a view-once
// flag. Sending view-once media needs a patched native E2EE binary, so send()
// is unavailable here and never falls back to a normal (permanent) send.
// Privacy: show() lets media be seen again that its sender meant to be seen
// once. Nothing is cached unless your code calls track().

const fs = require("fs");
const path = require("path");

const TTL_MS = 30 * 60 * 1000;
const MAX_ENTRIES = 200;
const MAX_BYTES = 50 * 1024 * 1024;
const MEDIA_TYPES = new Set(["photo", "video", "animated_image", "audio"]);
const ONCE_RE = /view_?once|seen_?once|^once$|_once$/i;
const SEND_UNAVAILABLE = "view-once send needs the patched native E2EE binary, which fca-nx does not include";

function flagged(o) {
  if (!o || typeof o !== "object") return false;
  if (o.isViewOnce === true || o.viewOnce === true || o.is_view_once === true || o.view_once === true || o.isOnce === true) return true;
  if (Number(o.message_ephemerality_type) === 1 || Number(o.messageEphemeralityType) === 1) return true;
  const type = o.ephemerality_type || o.ephemeralityType;
  return typeof type === "string" && ONCE_RE.test(type);
}

module.exports = function (defaultFuncs, api, ctx) {
  const cacheDir = path.join(process.cwd(), ".fca-nx", "onceview", String((ctx && ctx.userID) || "default"));
  const store = new Map();
  const listeners = new Set();

  const rm = (file) => { try { fs.unlinkSync(file); } catch (_) {} };
  const drop = (id) => {
    const rec = store.get(id);
    if (rec) rec.atts.forEach((a) => a.localPath && rm(a.localPath));
    store.delete(id);
  };

  function prune() {
    const now = Date.now();
    for (const [id, rec] of store) if (rec.expiry < now) drop(id);
    while (store.size > MAX_ENTRIES) drop(store.keys().next().value);
  }

  // Remove expired files left behind by an earlier process.
  try {
    for (const name of fs.readdirSync(cacheDir)) {
      const file = path.join(cacheDir, name);
      if (Date.now() - fs.statSync(file).mtimeMs > TTL_MS) rm(file);
    }
  } catch (_) {}

  const sweeper = setInterval(prune, 5 * 60 * 1000);
  if (sweeper.unref) sweeper.unref();

  function isViewOnce(event, att) {
    if (flagged(att) || flagged(event)) return true;
    return /view_?once/i.test(String((event && event.type) || ""));
  }

  async function download(att) {
    const url = att.type === "photo"
      ? att.largePreviewUrl || att.url || att.previewUrl
      : att.url || att.previewUrl;
    if (!/^https:\/\//.test(url || "")) return null;
    const res = await require("axios").get(url, { responseType: "arraybuffer", timeout: 30000, maxContentLength: MAX_BYTES });
    const ext = { video: "mp4", audio: "mp4", animated_image: "gif" }[att.type] || "jpg";
    fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    const file = path.join(cacheDir, `${Date.now()}_${Math.random().toString(36).slice(2, 10)}.${ext}`);
    fs.writeFileSync(file, Buffer.from(res.data), { mode: 0o600 });
    return file;
  }

  /** Cache the media of a view-once event. Resolves to the record, or null. */
  async function track(event) {
    try {
      prune();
      if (!event || !event.messageID) return null;
      const media = (event.attachments || []).filter((a) => a && MEDIA_TYPES.has(a.type) && isViewOnce(event, a));
      if (!media.length) return null;
      const rec = {
        messageID: String(event.messageID),
        threadID: String(event.threadID),
        senderID: String(event.senderID),
        viewOnce: true,
        atts: [],
        expiry: Date.now() + TTL_MS
      };
      for (const a of media) {
        let localPath = null;
        try { localPath = await download(a); } catch (_) {}
        rec.atts.push({ type: a.type, filename: a.filename, localPath });
      }
      drop(rec.messageID);
      store.set(rec.messageID, rec);
      listeners.forEach((fn) => { try { fn(rec, event); } catch (_) {} });
      return rec;
    } catch (_) {
      return null; // never break event dispatch
    }
  }

  function onReceived(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function get(messageID) {
    prune();
    return store.get(String(messageID)) || null;
  }

  /** Re-send cached media into the thread it arrived in. */
  function show(messageID, threadID, callback) {
    const promise = new Promise((resolve, reject) => {
      const rec = get(messageID);
      if (!rec) return reject(new Error("OnceView.show: media not cached (expired or never seen)"));
      if (String(threadID) !== rec.threadID) {
        return reject(new Error("OnceView.show: media can only be shown in the thread it was sent to"));
      }
      const files = rec.atts.filter((a) => a.localPath && fs.existsSync(a.localPath));
      if (!files.length) return reject(new Error("OnceView.show: media bytes are no longer available"));
      const streams = files.map((a) => fs.createReadStream(a.localPath));
      api.sendMessage({ body: "📸 Once-view media", attachment: streams }, rec.threadID,
        (err, info) => (err ? reject(err) : resolve(info)));
    });
    if (typeof callback !== "function") return promise;
    return promise.then((info) => callback(null, info), (err) => callback(err));
  }

  function send(threadID, media, options, callback) {
    const err = new Error("OnceView.send unavailable: " + SEND_UNAVAILABLE);
    err.code = "VIEW_ONCE_SEND_UNAVAILABLE";
    const cb = typeof options === "function" ? options : callback;
    if (typeof cb === "function") return Promise.resolve(cb(err));
    return Promise.reject(err);
  }

  function capabilities() {
    return {
      send: false,
      sendReason: SEND_UNAVAILABLE,
      receive: "only when the incoming event carries a view-once flag",
      show: "same-thread replay from a 30 minute disk cache"
    };
  }

  function clear() {
    for (const id of [...store.keys()]) drop(id);
  }

  return { isViewOnce, track, onReceived, get, show, send, clear, capabilities };
};

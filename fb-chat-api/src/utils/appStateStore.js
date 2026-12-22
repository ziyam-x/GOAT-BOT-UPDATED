"use strict";

/**
 * Durable, validated appstate persistence (pure Node, no dependencies).
 *
 *  - atomic: write temp file in the same directory, fsync, rename. A crash or
 *    kill mid-write can never leave a truncated appstate.json.
 *  - private: files are created with mode 0600. An appstate is equivalent to a
 *    logged-in session; it must not be world-readable.
 *  - validated: a state without c_user/xs (or with too few cookies) never
 *    replaces a good file, and a good file is copied to <file>.bak first.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const MIN_COOKIES = 5;
const REQUIRED_COOKIE_KEYS = ["c_user", "xs"];
const FILE_MODE = 0o600;

/** Accept the array form, or the legacy { appState: [...] } wrapper. */
function toCookieArray(state) {
  if (Array.isArray(state)) return state;
  if (state && typeof state === "object" && Array.isArray(state.appState)) return state.appState;
  return null;
}

function cookieMap(arr) {
  const m = Object.create(null);
  for (const c of arr) {
    const k = c && (c.key || c.name);
    if (k && typeof c.value === "string") m[k] = c.value;
  }
  return m;
}

function isValidAppState(state) {
  const arr = toCookieArray(state);
  if (!arr || arr.length < MIN_COOKIES) return false;
  for (const c of arr) {
    if (!c || typeof c !== "object") return false;
    const k = c.key || c.name;
    if (!k || typeof c.value !== "string" || !c.value) return false;
  }
  const m = cookieMap(arr);
  return REQUIRED_COOKIE_KEYS.every(k => m[k]);
}

function atomicWriteFileSync(filePath, data, mode = FILE_MODE) {
  const dir = path.dirname(filePath);
  const tmp = path.join(
    dir,
    "." + path.basename(filePath) + "." + process.pid + "." + crypto.randomBytes(4).toString("hex") + ".tmp"
  );
  let fd;
  try {
    fd = fs.openSync(tmp, "wx", mode);
    fs.writeSync(fd, data, 0, "utf8");
    try { fs.fsyncSync(fd); } catch (_) { /* fsync unsupported on some FS */ }
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, filePath);
    try { fs.chmodSync(filePath, mode); } catch (_) { /* e.g. Windows */ }
  } catch (e) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) {} }
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

function readValidAppState(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const arr = toCookieArray(parsed);
    return arr && isValidAppState(arr) ? arr : null;
  } catch (_) {
    return null;
  }
}

/**
 * Save `state` to `filePath` if it is a valid session.
 * Returns { saved, reason, cookies }.
 */
function saveAppStateToFile(filePath, state, opts = {}) {
  const { backup = true, shrinkRatio = 0.8 } = opts;
  const arr = toCookieArray(state);
  if (!isValidAppState(arr)) {
    return { saved: false, reason: "invalid_or_incomplete", cookies: arr ? arr.length : 0 };
  }
  const existing = fs.existsSync(filePath) ? readValidAppState(filePath) : null;
  if (existing) {
    const a = cookieMap(existing);
    const b = cookieMap(arr);
    const sameSession = a.c_user === b.c_user && a.xs === b.xs;
    // Same session but far fewer cookies => most likely a partial capture.
    // A rotated session (new xs) is always allowed: that is a legitimate update.
    if (sameSession && arr.length < existing.length * shrinkRatio) {
      return { saved: false, reason: "possible_truncation", cookies: arr.length };
    }
    if (backup) {
      try { atomicWriteFileSync(filePath + ".bak", JSON.stringify(existing, null, 2)); } catch (_) {}
    }
  }
  atomicWriteFileSync(filePath, JSON.stringify(arr, null, 2));
  return { saved: true, reason: null, cookies: arr.length };
}

module.exports = {
  MIN_COOKIES,
  REQUIRED_COOKIE_KEYS,
  FILE_MODE,
  isValidAppState,
  toCookieArray,
  atomicWriteFileSync,
  readValidAppState,
  saveAppStateToFile
};

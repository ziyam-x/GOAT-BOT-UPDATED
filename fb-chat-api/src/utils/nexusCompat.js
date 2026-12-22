"use strict";

/**
 * Compatibility layer for API modules ported from Nexus-FCA.
 *
 * Nexus modules were written against Nexus's own `utils` and `npmlog`.
 * This shim exposes the same names backed by fca-nx's utilities so the
 * ported modules run unchanged on top of the 7.x request/session stack.
 */

const base = require("./utils");
const log = require("../../func/logAdapter");

function getSignatureID() {
  return Math.floor(Math.random() * 2147483648).toString(16);
}

function getCurrentTimestamp() {
  return Date.now();
}

function fmt(tag, msg) {
  if (msg === undefined) return [tag];
  return [tag, msg instanceof Error ? msg : msg];
}

module.exports = {
  parseAndCheckLogin: base.parseAndCheckLogin,
  getType: base.getType,
  getGUID: base.getGUID,
  isReadableStream: base.isReadableStream,
  generateOfflineThreadingID: base.generateOfflineThreadingID,
  generateThreadingID: base.generateThreadingID,
  getFrom: base.getFrom,
  get: base.get,
  post: base.post,
  postFormData: base.postFormData,
  getSignatureID,
  getCurrentTimestamp,
  log: (tag, msg) => log.info(...fmt(tag, msg)),
  warn: (tag, msg) => log.warn(...fmt(tag, msg)),
  error: (tag, msg) => log.error(...fmt(tag, msg))
};

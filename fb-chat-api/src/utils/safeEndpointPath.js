"use strict";

/**
 * Keep diagnostics useful without copying URL credentials or query strings into logs.
 * Malformed values are deliberately not echoed back because they may contain secrets.
 */
function safeEndpointPath(value) {
  try {
    const parsed = new URL(String(value));
    const pathname = parsed.pathname.replace(/\d{5,}/g, "<id>");
    return `${parsed.origin}${pathname}`;
  } catch (_) {
    return "<invalid-url>";
  }
}

module.exports = { safeEndpointPath };

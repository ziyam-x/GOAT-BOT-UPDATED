"use strict";

// View-once flag passthrough for incoming events (fca-nx port by xalman).

const VIEW_ONCE_KEYS = [
  "viewOnce", "isViewOnce", "is_view_once", "view_once", "isOnce",
  "ephemerality_type", "ephemeralityType",
  "message_ephemerality_type", "messageEphemeralityType"
];

/** Copy view-once flags that exist on the raw sources onto a formatted object. */
function copyViewOnceFlags(target, ...sources) {
  if (!target) return target;
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    for (const key of VIEW_ONCE_KEYS) {
      if (src[key] !== undefined && target[key] === undefined) target[key] = src[key];
    }
  }
  return target;
}

module.exports = { VIEW_ONCE_KEYS, copyViewOnceFlags };

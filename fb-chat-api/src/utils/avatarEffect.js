"use strict";

// Bundled GIFs for avatar effects (1000-1003).
// Adapted from metachat avatarEffect.js; fca-nx port by xalman.

const fs = require("fs");
const path = require("path");

const GIF_DIR = path.join(__dirname, "..", "..", "assets", "avatar-effects");
const GIF_FILES = {
  1000: "avatar_love.gif",
  1001: "avatar_angry.gif",
  1002: "avatar_laugh.gif",
  1003: "avatar_cry.gif"
};

/** A fresh read stream of the effect's GIF, or null when the file is not there. */
function openAvatarGif(effectId) {
  const file = GIF_FILES[effectId];
  if (!file) return null;
  const full = path.join(GIF_DIR, file);
  return fs.existsSync(full) ? fs.createReadStream(full) : null;
}

module.exports = { GIF_DIR, GIF_FILES, openAvatarGif };

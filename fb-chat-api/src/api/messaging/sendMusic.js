"use strict";

// Backward-compatible convenience alias for sending an audio file.
// This sends playable uploaded audio through sendMessage's LightSpeed MEDIA
// path; it does not create a native music/XMA share card.
module.exports = require("./sendAudio");

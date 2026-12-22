"use strict";

const fs = require("fs");
const { Readable } = require("stream");

function audioContentType(filename) {
  const ext = String(filename || "").split(".").pop().toLowerCase();
  return ({
    mp3: "audio/mpeg", m4a: "audio/mp4", mp4: "audio/mp4",
    aac: "audio/aac", wav: "audio/wav", ogg: "audio/ogg",
    oga: "audio/ogg", opus: "audio/opus", flac: "audio/flac",
    aiff: "audio/aiff", wma: "audio/x-ms-wma"
  })[ext] || "application/octet-stream";
}

function decorate(stream, filename) {
  stream.filename = filename || "audio.bin";
  stream.contentType = audioContentType(stream.filename);
  return stream;
}

function toReadableAudio(input) {
  if (input instanceof Readable) return decorate(input, input.filename || input.path);
  if (Buffer.isBuffer(input)) return decorate(Readable.from([input]), "audio.bin");

  if (typeof input === "string") {
    if (!fs.existsSync(input) || !fs.statSync(input).isFile()) {
      throw new Error("sendAudio: audioPath must point to an existing file.");
    }
    return decorate(fs.createReadStream(input), require("path").basename(input));
  }

  if (input && typeof input === "object") {
    if (input.stream instanceof Readable) return decorate(input.stream, input.filename || input.stream.filename);
    if (input.buffer && Buffer.isBuffer(input.buffer)) return decorate(Readable.from([input.buffer]), input.filename || "audio.bin");
    if (input.path) return decorate(toReadableAudio(String(input.path)), input.filename || require("path").basename(String(input.path)));
  }

  throw new TypeError("sendAudio: provide a file path, Buffer, or Node.js Readable stream.");
}

module.exports = function (defaultFuncs, api) {
  return function sendAudio(threadID, audioInput, caption, callback) {
    if (typeof caption === "function") {
      callback = caption;
      caption = "";
    }
    const hasCallback = typeof callback === "function";

    const run = async () => {
      if (threadID === undefined || threadID === null || String(threadID).trim() === "") {
        throw new Error("sendAudio: threadID is required.");
      }
      if (typeof api.sendMessage !== "function") {
        throw new Error("sendAudio: api.sendMessage is unavailable.");
      }

      const stream = toReadableAudio(audioInput);
      // sendMessage uses the existing MQTT/LightSpeed media path first,
      // uploads the audio, then sends its returned audio_id as MEDIA.
      // It may use the library's existing supported fallback when MQTT
      // is unavailable; no fabricated XMA/music-card payload is created.
      return api.sendMessage({
        body: caption == null ? "" : String(caption),
        attachment: stream
      }, String(threadID));
    };

    const promise = run();
    if (hasCallback) {
      return promise.then(
        result => {
          callback(null, result);
          return result;
        },
        error => {
          callback(error);
          return undefined;
        }
      );
    }
    return promise;
  };
};

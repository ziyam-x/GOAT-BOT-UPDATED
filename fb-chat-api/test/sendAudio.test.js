"use strict";

const assert = require("assert");
const { Readable } = require("stream");
const sendAudioFactory = require("../src/api/messaging/sendAudio");
const sendMusicFactory = require("../src/api/messaging/sendMusic");

describe("sendAudio / sendMusic", function () {
  it("uploads a readable stream through api.sendMessage", async function () {
    let received;
    const api = {
      sendMessage: async (message, threadID) => {
        received = { message, threadID };
        return { messageID: "test-message" };
      }
    };
    const sendAudio = sendAudioFactory({}, api, {});
    const result = await sendAudio("123", Readable.from([Buffer.from("audio")]), "caption");

    assert.strictEqual(result.messageID, "test-message");
    assert.strictEqual(received.threadID, "123");
    assert.strictEqual(received.message.body, "caption");
    assert.ok(received.message.attachment instanceof Readable);
  });

  it("exposes sendMusic as the same audio-attachment behavior", async function () {
    let received;
    const api = {
      sendMessage: async (message, threadID) => {
        received = { message, threadID };
        return { ok: true };
      }
    };
    const sendMusic = sendMusicFactory({}, api, {});
    const result = await sendMusic("456", Buffer.from("audio"));

    assert.deepStrictEqual(result, { ok: true });
    assert.strictEqual(received.threadID, "456");
    assert.ok(received.message.attachment instanceof Readable);
  });

  it("accepts a local audio path and preserves its filename", async function () {
    const fs = require("fs");
    const os = require("os");
    const path = require("path");
    const file = path.join(os.tmpdir(), "fca-send-audio-test.mp3");
    fs.writeFileSync(file, Buffer.from("audio"));
    let received;
    const api = {
      sendMessage: async (message, threadID) => {
        received = message;
        return { ok: true };
      }
    };
    try {
      const sendAudio = sendAudioFactory({}, api, {});
      await sendAudio("789", file);
      assert.strictEqual(received.attachment.filename, "fca-send-audio-test.mp3");
      assert.strictEqual(received.attachment.contentType, "audio/mpeg");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("reports invalid thread IDs", async function () {
    const sendAudio = sendAudioFactory({}, { sendMessage: async () => ({}) }, {});
    await assert.rejects(sendAudio("", Buffer.from("audio")), /threadID is required/);
  });
});

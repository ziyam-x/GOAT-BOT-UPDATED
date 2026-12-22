"use strict";

// Builds real MQTT payloads against a fake client (no network).
// Runs under `npm test` (mocha) or `node --test test/messengerPorts.test.js`.
const { describe, it, before, after } = typeof globalThis.describe === "function" ? globalThis : require("node:test");
const assert = require("assert");
const { EventEmitter } = require("events");
const fs = require("fs");
const os = require("os");
const path = require("path");

const gifs = require("../src/utils/avatarEffect");

function fakeClient() {
  const client = new EventEmitter();
  client.connected = true;
  client.sent = [];
  client.publish = (topic, data, opts, done) => {
    const content = JSON.parse(data);
    client.sent.push(content);
    done && done();
    const step = [1, [5, "replaceOptimsiticMessage", "otid", "mid.test"]];
    setImmediate(() => client.emit("message", "/ls_resp", Buffer.from(JSON.stringify({
      request_id: content.request_id, payload: JSON.stringify({ step })
    }))));
  };
  return client;
}

const task46 = (content) => JSON.parse(JSON.parse(content.payload).tasks.find((t) => t.label === "46").payload);

/** sendMessage with the uploader and the GIF files replaced, restored afterwards. */
async function send(msg) {
  const uploadPath = require.resolve("../src/api/messaging/uploadAttachment");
  const sendPath = require.resolve("../src/api/socket/sendMessage");
  const realUpload = require.cache[uploadPath];
  const realOpen = gifs.openAvatarGif;
  const uploaded = [];
  require.cache[uploadPath] = {
    id: uploadPath, filename: uploadPath, loaded: true,
    exports: () => async (list) => list.map((s) => { uploaded.push(path.basename(s.path)); s.destroy(); return { gif_id: "999" }; })
  };
  delete require.cache[sendPath];
  const tmp = path.join(os.tmpdir(), "fca-nx-test-avatar.gif");
  fs.writeFileSync(tmp, "GIF89a");
  gifs.openAvatarGif = (id) => {
    const s = fs.createReadStream(tmp);
    s.path = gifs.GIF_FILES[id];
    s.on("error", () => {});
    return s;
  };
  try {
    const mqttClient = fakeClient();
    const ctx = { mqttClient, globalOptions: {} };
    const result = await require(sendPath)({}, {}, ctx)(msg, "1234567890");
    return { payload: task46(mqttClient.sent[0]), result, uploaded };
  } finally {
    gifs.openAvatarGif = realOpen;
    if (realUpload) require.cache[uploadPath] = realUpload;
    else delete require.cache[uploadPath];
    delete require.cache[sendPath];
  }
}

const style = (payload) => JSON.parse(payload.metadata_dataclass).power_up.power_up_style;

describe("8.0.0 MQTT payloads", () => {
  // No send pacing while these run; the previous setting is restored.
  const previousDelay = process.env.FCA_NX_SEND_DELAY_MS;
  before(() => { process.env.FCA_NX_SEND_DELAY_MS = "0"; });
  after(() => {
    if (previousDelay === undefined) delete process.env.FCA_NX_SEND_DELAY_MS;
    else process.env.FCA_NX_SEND_DELAY_MS = previousDelay;
  });

  it("FIRE bubble effect", async () => {
    const { payload, uploaded } = await send({ body: "hi", effect: "FIRE" });
    assert.strictEqual(payload.send_type, 1);
    assert.strictEqual(payload.power_up_style, 4);
    assert.strictEqual(payload.source, 2097153);
    assert.deepStrictEqual(uploaded, []);
  });

  it("AVATAR_LOVE attaches its GIF", async () => {
    const { payload, uploaded, result } = await send({ effect: "AVATAR_LOVE" });
    assert.strictEqual(payload.send_type, 9);
    assert.strictEqual(payload.power_up_style, 1000);
    assert.strictEqual(style(payload), "AVATAR_LOVE");
    assert.deepStrictEqual(payload.attachment_fbids, ["999"]);
    assert.deepStrictEqual(uploaded, ["avatar_love.gif"]);
    assert.strictEqual(result.messageID, "mid.test");
  });

  for (const name of ["AVATAR_ANGER", "AVATAR_ANGRY", 1001]) {
    it(`${name} goes out as AVATAR_ANGRY 1001`, async () => {
      const msg = { effect: name };
      const { payload, uploaded } = await send(msg);
      assert.strictEqual(payload.send_type, 9);
      assert.strictEqual(payload.power_up_style, 1001);
      assert.strictEqual(style(payload), "AVATAR_ANGRY");
      assert.deepStrictEqual(uploaded, ["avatar_angry.gif"]);
      assert.strictEqual(msg.attachment, undefined, "caller's message is not modified");
    });
  }

  it("a caller's attachment wins over the GIF", async () => {
    const { payload, uploaded } = await send({ effect: "AVATAR_CRY", attachment: [["photo", "555"]] });
    assert.strictEqual(payload.send_type, 9);
    assert.deepStrictEqual(payload.attachment_fbids, ["555"]);
    assert.deepStrictEqual(uploaded, []);
  });

  it("bump is a reply with reply_type 1", async () => {
    const mqttClient = fakeClient();
    const bump = require("../src/api/socket/bumpMessage")({}, {}, { mqttClient, globalOptions: {} });
    const result = await bump("mid.target", "1234567890");
    const payload = task46(mqttClient.sent[0]);
    assert.deepStrictEqual(payload.reply_metadata, { reply_source_id: "mid.target", reply_source_type: 1, reply_type: 1 });
    assert.strictEqual(payload.send_type, 1);
    assert.strictEqual(result.messageID, "mid.test");
  });

  it("music sticker uses send_type 6 with the audio URL", async () => {
    const mqttClient = fakeClient();
    const music = require("../src/api/socket/sendMusicSticker")({}, {}, { mqttClient, globalOptions: {} });
    await music({ id: "1", title: "t", audioUrl: "https://example.com/a.mp4" }, "1234567890");
    const payload = task46(mqttClient.sent[0]);
    assert.strictEqual(payload.send_type, 6);
    assert.strictEqual(payload.source, 2097153);
    assert.strictEqual(payload.url, "https://example.com/a.mp4");
    assert.strictEqual(JSON.parse(mqttClient.sent[0].payload).version_id, "24804310205905615");
  });

  it("view-once send is reported and refused as unavailable", async () => {
    const once = require("../src/api/messaging/OnceView")({}, {}, { userID: "test" });
    assert.strictEqual(once.capabilities().send, false);
    assert.strictEqual(once.isViewOnce({ attachments: [] }, { message_ephemerality_type: 1 }), true);
    assert.strictEqual(once.isViewOnce({ type: "message" }, { type: "photo" }), false);
    await assert.rejects(once.send("1", Buffer.alloc(1)), /unavailable/);
  });

  it("GoatBot call styles: reply id as 3rd argument, await with callback", async () => {
    const mqttClient = fakeClient();
    const ctx = { mqttClient, globalOptions: {}, wsReqNumber: 0, wsTaskNumber: 0 };
    const sendMessage = require("../src/api/socket/sendMessage")({}, {}, ctx);
    await sendMessage("a", "1234567890", "mid.reply");
    assert.strictEqual(task46(mqttClient.sent[0]).reply_metadata.reply_source_id, "mid.reply");

    let calls = 0;
    await sendMessage("b", "1234567890", () => { calls++; throw new Error("boom"); });
    assert.strictEqual(calls, 1);
    assert.strictEqual(mqttClient.sent.length, 2, "no second send");
    assert.strictEqual(ctx.sentThreads.get("mid.test"), "1234567890");
  });

  it("shareContact settles when a messageID is passed", async () => {
    const mqttClient = fakeClient();
    const share = require("../src/api/messaging/shareContact")({}, {}, { mqttClient, wsReqNumber: 0 });
    assert.deepStrictEqual(await share("1", "1", "2", "mid.x"), { success: true });
  });
});

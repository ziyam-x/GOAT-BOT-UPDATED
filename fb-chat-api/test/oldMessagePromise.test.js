"use strict";

const assert = require("assert");
const { Readable } = require("stream");

function stub(relativePath, exports) {
  const filename = require.resolve(relativePath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports, children: [], paths: [] };
  return () => {
    if (previous) require.cache[filename] = previous;
    else delete require.cache[filename];
  };
}

describe("OldMessage Promise returns", function () {
  let restores = [];
  let createOldMessage;

  beforeEach(function () {
    const utils = {
      isReadableStream: value => !!value && typeof value.on === "function",
      parseAndCheckLogin: () => value => value,
      getType: value => Array.isArray(value) ? "Array" : (value === null ? "Null" : value.constructor.name),
      generateOfflineThreadingID: () => "offline-id",
      getGUID: () => "00000000-0000-4000-8000-000000000000"
    };
    restores.push(stub("../src/utils/utils", utils));
    restores.push(stub("../src/utils/logger", { error() {} }));
    delete require.cache[require.resolve("../src/api/socket/OldMessage")];
    createOldMessage = require("../src/api/socket/OldMessage");
  });

  afterEach(function () {
    delete require.cache[require.resolve("../src/api/socket/OldMessage")];
    while (restores.length) restores.pop()();
  });

  function makeOldMessage() {
    const defaultFuncs = {
      post(url) {
        if (url.includes("fromURI")) {
          return Promise.resolve({ payload: { share_data: { share_params: { image_ids: ["image-id"] } } } });
        }
        return Promise.resolve({ payload: { actions: [{ message_id: "message-id", thread_fbid: "thread-id" }], timestamp: 42 } });
      },
      postFormData() {
        return Promise.resolve({ payload: { metadata: [{ image_id: "uploaded-image" }] } });
      }
    };
    const ctx = { jar: {}, userID: "user-id", globalOptions: {} };
    return createOldMessage(defaultFuncs, {}, ctx);
  }

  for (const [name, message] of [
    ["sticker", { sticker: "sticker-id" }],
    ["emoji", { emoji: "wave" }],
    ["URL", { url: "https://example.invalid" }],
    ["attachment", { attachment: Readable.from([Buffer.from("file")]) }]
  ]) {
    it(`${name} form returns a resolving Promise when callback is omitted`, async function () {
      const oldMessage = makeOldMessage();
      const resultPromise = oldMessage(message, "thread-id", undefined, undefined, false);
      assert.ok(resultPromise && typeof resultPromise.then === "function");
      const result = await resultPromise;
      assert.strictEqual(result.messageID, "message-id");
      assert.strictEqual(result.threadID, "thread-id");
    });
  }

  it("preserves callback-style sends", async function () {
    const oldMessage = makeOldMessage();
    const result = await new Promise((resolve, reject) => {
      oldMessage({ sticker: "sticker-id" }, "thread-id", (err, data) => err ? reject(err) : resolve(data));
    });
    assert.strictEqual(result.messageID, "message-id");
  });

  for (const [name, message] of [
    ["sticker", { sticker: "sticker-id" }],
    ["emoji", { emoji: "wave" }],
    ["URL", { url: "https://example.invalid" }],
    ["attachment", { attachment: Readable.from([Buffer.from("file")]) }]
  ]) {
    it(`preserves callback completion for ${name} sends`, async function () {
      const oldMessage = makeOldMessage();
      const result = await new Promise((resolve, reject) => {
        oldMessage(message, "thread-id", (err, data) => err ? reject(err) : resolve(data));
      });
      assert.strictEqual(result.messageID, "message-id");
      assert.strictEqual(result.threadID, "thread-id");
    });
  }
});

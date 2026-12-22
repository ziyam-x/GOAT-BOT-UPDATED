"use strict";

const assert = require("assert");

function stub(relativePath, exports) {
  const filename = require.resolve(relativePath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports, children: [], paths: [] };
  return () => {
    if (previous) require.cache[filename] = previous;
    else delete require.cache[filename];
  };
}

describe("parseDelta malformed item isolation", function () {
  let restores = [];
  let parseDelta;

  beforeEach(function () {
    const format = {
      formatDeltaEvent() {}, formatMessage() {}, _formatAttachment() { return {}; },
      formatDeltaMessage() {}, formatDeltaReadReceipt() {}, formatID: x => x,
      getType: x => Array.isArray(x) ? "Array" : typeof x,
      decodeClientPayload: () => ({ deltas: [
        { deltaMessageReply: { message: null } },
        { deltaMessageReaction: {
          threadKey: { threadFbId: "thread-id" }, messageId: "message-id",
          reaction: "like", senderId: "sender-id", userId: "user-id"
        } }
      ] }),
      getMentionsFromDeltaMessage() { return {}; }
    };
    restores.push(stub("../src/utils/format", format));
    restores.push(stub("../func/logger", () => {}));
    delete require.cache[require.resolve("../src/api/socket/core/parseDelta")];
    parseDelta = require("../src/api/socket/core/parseDelta")({ parseAndCheckLogin() {} });
  });

  afterEach(function () {
    delete require.cache[require.resolve("../src/api/socket/core/parseDelta")];
    while (restores.length) restores.pop()();
  });

  it("continues processing subsequent valid deltas", function () {
    const events = [];
    const ctx = { globalOptions: { listenEvents: true } };
    parseDelta({}, {}, ctx, (err, event) => events.push({ err, event }), {
      delta: { class: "ClientPayload", payload: "test" }
    });
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].event.type, "message_reaction");
    assert.strictEqual(events[0].event.threadID, "thread-id");
  });
});

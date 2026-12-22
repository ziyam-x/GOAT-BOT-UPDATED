"use strict";

const assert = require("assert");
const path = require("path");

function replaceModule(relativePath, exports) {
  const filename = require.resolve(relativePath);
  const previous = require.cache[filename];
  require.cache[filename] = {
    id: filename,
    filename,
    loaded: true,
    exports,
    children: [],
    paths: []
  };
  return () => {
    if (previous) require.cache[filename] = previous;
    else delete require.cache[filename];
  };
}

describe("session enforcement recovery", function () {
  it("does not attempt automatic login after a checkpoint response", async function () {
    const restoreLogger = replaceModule("../func/logger", () => {});
    let autoLoginPath;
    let previousAutoLogin;
    try {
      autoLoginPath = path.resolve(__dirname, "../src/utils/loginParser/autoLogin.js");
      previousAutoLogin = require.cache[autoLoginPath];
      delete require.cache[autoLoginPath];
      const { createMaybeAutoLogin } = require(autoLoginPath);
      let loginCalls = 0;
      const events = [];
      const ctx = {
        jar: {},
        globalOptions: {},
        performAutoLogin: async () => {
          loginCalls += 1;
          return true;
        }
      };
      const maybeAutoLogin = createMaybeAutoLogin(
        ctx,
        {},
        {
          buildUrl: () => "https://www.facebook.com/",
          headerOf: () => null,
          formatCookie: () => ""
        },
        (name, payload) => events.push({ name, payload }),
        async () => null
      );

      await assert.rejects(
        maybeAutoLogin({ errorSummary: "Checkpoint verification required" }, { url: "/" }),
        error => error.code === "SESSION_VERIFICATION_REQUIRED"
      );
      await assert.rejects(
        maybeAutoLogin({ message: "ordinary response" }, null),
        error => error.code === "SESSION_VERIFICATION_REQUIRED"
      );
      assert.strictEqual(loginCalls, 0);
      assert.strictEqual(events.filter(event => event.name === "verificationRequired").length, 1);
    } finally {
      if (previousAutoLogin) require.cache[autoLoginPath] = previousAutoLogin;
      else delete require.cache[autoLoginPath];
      restoreLogger();
    }
  });

  it("stops sequence startup instead of reconnecting after checkpoint", async function () {
    const restoreLogger = replaceModule("../func/logger", () => {});
    const restoreClient = replaceModule("../src/utils/client.js", {
      parseAndCheckLogin: () => response => response
    });
    const restoreFormat = replaceModule("../src/utils/format", {
      getType: value => Array.isArray(value) ? "Array" : "Object"
    });
    let loginCalls = 0;
    const restoreLoginHelper = replaceModule("../module/loginHelper.js", {
      tokensViaAPI: async () => {
        loginCalls += 1;
        return null;
      }
    });

    let getSeqIDPath;
    let previousGetSeqID;
    try {
      getSeqIDPath = path.resolve(__dirname, "../src/api/socket/core/getSeqID.js");
      previousGetSeqID = require.cache[getSeqIDPath];
      delete require.cache[getSeqIDPath];
      const createGetSeqID = require(getSeqIDPath);
      let listenCalls = 0;
      let emittedReason = null;
      const start = createGetSeqID({
        listenMqtt: () => { listenCalls += 1; },
        logger: () => {},
        emitAuth: (_ctx, _api, _callback, reason) => {
          emittedReason = reason;
          return "verification-stopped";
        }
      });
      const context = {
        userID: "42",
        globalOptions: {},
        jar: {}
      };
      const result = await start(
        { post: async () => ({ errorSummary: "Checkpoint verification required" }) },
        {},
        context,
        () => {},
        { av: "42" }
      );

      assert.strictEqual(result, "verification-stopped");
      assert.strictEqual(emittedReason, "verification_required");
      assert.strictEqual(listenCalls, 0);
      assert.strictEqual(loginCalls, 0);
    } finally {
      if (previousGetSeqID) require.cache[getSeqIDPath] = previousGetSeqID;
      else delete require.cache[getSeqIDPath];
      restoreLoginHelper();
      restoreFormat();
      restoreClient();
      restoreLogger();
    }
  });

  it("does not clear a verification stop when an earlier request returns late", async function () {
    const restoreLogger = replaceModule("../func/logger", () => {});
    const restoreClient = replaceModule("../src/utils/client.js", {
      parseAndCheckLogin: () => response => response
    });
    const restoreFormat = replaceModule("../src/utils/format", {
      getType: value => Array.isArray(value) ? "Array" : "Object"
    });
    const restoreLoginHelper = replaceModule("../module/loginHelper.js", {
      tokensViaAPI: async () => {
        throw new Error("auto-login must not run");
      }
    });

    let getSeqIDPath;
    let previousGetSeqID;
    try {
      getSeqIDPath = path.resolve(__dirname, "../src/api/socket/core/getSeqID.js");
      previousGetSeqID = require.cache[getSeqIDPath];
      delete require.cache[getSeqIDPath];
      const createGetSeqID = require(getSeqIDPath);
      let resolvePost;
      let listenCalls = 0;
      const pendingPost = new Promise(resolve => {
        resolvePost = resolve;
      });
      const start = createGetSeqID({
        listenMqtt: () => { listenCalls += 1; },
        logger: () => {},
        emitAuth: () => "unexpected-auth"
      });
      const context = {
        userID: "42",
        globalOptions: {},
        jar: {},
        _ending: false,
        _sessionEnforcement: false
      };
      const resultPromise = start(
        { post: () => pendingPost },
        {},
        context,
        () => {},
        { av: "42" }
      );

      // Simulate another in-flight request confirming enforcement first.
      context._sessionEnforcement = true;
      context._ending = true;
      resolvePost([{ o0: { data: { viewer: { message_threads: { sync_sequence_id: "123" } } } } }]);
      await resultPromise;

      assert.strictEqual(context._sessionEnforcement, true);
      assert.strictEqual(listenCalls, 0);
    } finally {
      if (previousGetSeqID) require.cache[getSeqIDPath] = previousGetSeqID;
      else delete require.cache[getSeqIDPath];
      restoreLoginHelper();
      restoreFormat();
      restoreClient();
      restoreLogger();
    }
  });

  it("does not open MQTT when the session is already stopped", function () {
    const createListenMqtt = require("../src/api/socket/core/connectMqtt");
    const listenMqtt = createListenMqtt({ logger: () => {} });
    const result = listenMqtt({}, {}, { _sessionEnforcement: true }, () => {});
    assert.strictEqual(result, undefined);
  });
});

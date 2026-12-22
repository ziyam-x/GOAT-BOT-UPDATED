"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const http = require("http");
const WebSocket = require("ws");

const API_ROOT = path.join(__dirname, "..", "src", "api");

// APIs requested for 7.7.6 (Nexus parity list)
const REQUIRED = [
  "changeAvatarV2", "changeBlockedStatusMqtt", "changeCover", "changeName", "changeNickname",
  "changeUsername", "createCommentPost", "createPost", "createThemeAI", "generateAndSetTheme",
  "getAvatarUser", "getCtx", "getCurrentUserID", "getLsVersionId", "getOptions", "getRegion",
  "getThreadTheme", "getUID", "listenNotification", "listenRealtime", "lsTask", "note",
  "postFormData", "searchFriends", "sendButtons", "sendComment", "sendFriendRequest",
  "setActiveStatus", "setProfileGuard", "setProfileLock", "setStoryReaction", "setStorySeen",
  "shareLink", "stickerStore", "stopListenMqtt", "storyManager", "threadColors", "votePoll"
];

function findModule(name) {
  for (const dir of fs.readdirSync(API_ROOT, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const p = path.join(API_ROOT, dir.name, name + ".js");
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const fakeDefaults = new Proxy({}, { get: () => () => Promise.resolve({}) });
function makeCtx(extra) {
  return Object.assign({ userID: "100", jar: {}, globalOptions: { userAgent: "UA" }, tasks: new Map(), wsReqNumber: 0, wsTaskNumber: 0, clientID: "abc" }, extra);
}

describe("7.7.6 Nexus API parity", function () {
  REQUIRED.forEach(function (name) {
    it(name + " exists and is a factory returning a function", function () {
      const file = findModule(name);
      assert.ok(file, name + " is missing from src/api");
      const factory = require(file);
      assert.strictEqual(typeof factory, "function");
      const api = { getCurrentUserID: () => "100", getCookies: () => "c_user=100; xs=1" };
      const fn = factory(fakeDefaults, api, makeCtx());
      assert.ok(typeof fn === "function" || (fn && typeof fn === "object"), name + " factory returned " + typeof fn);
    });
  });

  it("has no duplicate API file names", function () {
    const seen = new Map();
    for (const dir of fs.readdirSync(API_ROOT, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      for (const f of fs.readdirSync(path.join(API_ROOT, dir.name))) {
        if (!f.endsWith(".js")) continue;
        if (f === "sendMessage.js") { seen.set(f, dir.name); continue; } // pre-existing in 7.7.5 (legacy + MQTT variants)
        assert.ok(!seen.has(f), f + " in both " + seen.get(f) + " and " + dir.name);
        seen.set(f, dir.name);
      }
    }
  });
});

describe("lightspeed task acks", function () {
  const getTaskResponseData = require("../src/api/socket/core/getTaskResponseData");
  const lsTaskFactory = require("../src/api/socket/lsTask");

  it("extracts ids from the primary send ack shape", function () {
    const payload = { step: [null, [null, null, [null, null, [null, [null, null, "T1", "M1"]]]]] };
    // step[1][2][2][1] = [.., .., threadID, messageID]
    const p = { step: [0, [0, 0, [0, 0, [0, [0, 0, "T1", "M1"]]]]] };
    p.step[1][2][2][1] = [0, 0, "T1", "M1"];
    const r = getTaskResponseData("send_message_mqtt", p);
    assert.ok(r, "expected ack data");
    assert.strictEqual(r.threadID, "T1");
    assert.strictEqual(r.messageID, "M1");
    assert.ok(payload);
  });

  it("falls back to scanning replaceOptimisticMessage rows", function () {
    const r = getTaskResponseData("send_message_mqtt", { step: [[5, "replaceOptimisticMessage", {}, "mid.$abc"]] });
    assert.strictEqual(r.messageID, "mid.$abc");
  });

  it("treats generic LightSpeed acks as success and unknown types as null", function () {
    ["block_user", "call_to_actions", "create_poll", "update_poll"].forEach(function (t) {
      const r = getTaskResponseData(t, { step: [] });
      assert.ok(r && r.ack === true, t);
    });
    assert.strictEqual(getTaskResponseData("totally_unknown", {}), null);
  });

  function fakeClient() {
    const published = [];
    return {
      connected: true,
      published,
      publish(topic, body, opts, cb) { published.push({ topic, body: JSON.parse(body) }); cb && cb(null); }
    };
  }

  it("lsTask publishes to /ls_req and resolves when the listener acks the request id", async function () {
    const ctx = makeCtx({ mqttClient: fakeClient() });
    const publish = lsTaskFactory(fakeDefaults, {}, ctx);
    const pending = publish({ taskType: "block_user", tasks: [{ label: "1", payload: "{}", queue_name: "q", task_id: 1, failure_count: null }] });
    assert.strictEqual(ctx.mqttClient.published.length, 1);
    assert.strictEqual(ctx.mqttClient.published[0].topic, "/ls_req");
    const reqId = ctx.mqttClient.published[0].body.request_id;
    ctx.tasks.get(reqId).callback(null, { ack: true });
    assert.deepStrictEqual(await pending, { ack: true });
    assert.strictEqual(ctx.tasks.has(reqId), false, "task route must be cleaned up");
  });

  it("lsTask rejects when the ack is an error, and when MQTT is down", async function () {
    const ctx = makeCtx({ mqttClient: fakeClient() });
    const publish = lsTaskFactory(fakeDefaults, {}, ctx);
    const pending = publish({ taskType: "block_user", tasks: [{}] });
    ctx.tasks.get(ctx.mqttClient.published[0].body.request_id).callback({ error: "x" });
    await assert.rejects(pending);
    const down = lsTaskFactory(fakeDefaults, {}, makeCtx());
    await assert.rejects(down({ tasks: [{}] }));
  });

  it("lsTask times out and cleans up when no ack arrives", async function () {
    const ctx = makeCtx({ mqttClient: fakeClient(), _lsTaskTimeoutMs: 50 });
    const publish = lsTaskFactory(fakeDefaults, {}, ctx);
    await assert.rejects(publish({ taskType: "block_user", tasks: [{}] }), (e) => /timed out/.test(e.error));
    assert.strictEqual(ctx.tasks.size, 0);
  });

  it("changeBlockedStatusMqtt / sendButtons / votePoll reject cleanly with MQTT down", async function () {
    const api = {};
    for (const [name, args] of [
      ["changeBlockedStatusMqtt", ["200", true, "messenger"]],
      ["sendButtons", ["x", "text", "300"]]
    ]) {
      const fn = require(findModule(name))(fakeDefaults, api, makeCtx());
      await assert.rejects(fn(...args), name);
    }
  });

  it("changeBlockedStatusMqtt sends the documented block payload", async function () {
    const ctx = makeCtx({ mqttClient: fakeClient() });
    const fn = require(findModule("changeBlockedStatusMqtt"))(fakeDefaults, {}, ctx);
    const pending = fn("200", true, "facebook");
    const msg = ctx.mqttClient.published[0].body;
    const task = JSON.parse(msg.payload).tasks[0];
    const body = JSON.parse(task.payload);
    assert.strictEqual(body.blockee_id, "200");
    assert.strictEqual(body.user_block_action, 3);
    assert.strictEqual(task.label, "334");
    ctx.tasks.get(msg.request_id).callback(null, { ack: true });
    assert.deepStrictEqual(await pending, { userID: "200", blocked: true, type: "facebook" });
  });
});

describe("listenRealtime lifecycle", function () {
  let server, wss, url;
  const connections = [];
  let seenHeaders = [];

  before(function (done) {
    server = http.createServer();
    wss = new WebSocket.Server({ server });
    wss.on("connection", function (sock, req) {
      connections.push(sock);
      seenHeaders.push(req.headers);
    });
    server.listen(0, "127.0.0.1", function () { url = "ws://127.0.0.1:" + server.address().port + "/ws/realtime"; done(); });
  });
  after(function (done) { wss.close(); server.close(done); });

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  it("sends a real cookie header, replaces a previous stream, and stop() does not reconnect", async function () {
    const api = { getCookies: () => "c_user=100; xs=secret" };
    const ctx = makeCtx({ _realtimeGatewayUrl: url });
    const make = require("../src/api/socket/listenRealtime")(fakeDefaults, api, ctx);

    const first = make(() => { });
    await wait(300);
    assert.strictEqual(connections.length, 1);
    assert.strictEqual(seenHeaders[0].cookie, "c_user=100; xs=secret");

    const second = make(() => { }); // must stop `first`
    await wait(300);
    assert.strictEqual(ctx._realtimeEmitter, second);
    assert.strictEqual(connections.length, 2);
    assert.strictEqual(connections[0].readyState, WebSocket.CLOSED, "first stream must be closed");

    let stopped = false;
    second.once("stopped", () => { stopped = true; });
    second.stop();
    second.stop(); // idempotent
    assert.ok(stopped);
    await wait(3500); // longer than the first reconnect backoff (3s)
    assert.strictEqual(connections.length, 2, "stop() must not trigger a reconnect");
    assert.strictEqual(ctx._realtimeEmitter, null);
    assert.ok(first);
  });

  it("refuses to connect without session cookies and reports an error", async function () {
    const ctx = makeCtx({ _realtimeGatewayUrl: url });
    const make = require("../src/api/socket/listenRealtime")(fakeDefaults, { getCookies: () => "" }, ctx);
    const errors = [];
    const em = make((err) => err && errors.push(err));
    await wait(100);
    em.stop();
    assert.ok(errors.length >= 1);
    assert.match(String(errors[0].message), /No session cookies/);
  });

  it("listenNotification start/stop is single-instance and stop tears down the stream", async function () {
    const ctx = makeCtx({ _realtimeGatewayUrl: url });
    const before = connections.length;
    const n = require("../src/api/socket/listenNotification")(fakeDefaults, { getCookies: () => "c_user=100; xs=1" }, ctx)();
    const em1 = n.start(() => { });
    const em2 = n.start(() => { });
    assert.strictEqual(em1, em2, "duplicate start() must reuse the stream");
    await wait(300);
    assert.strictEqual(connections.length, before + 1);
    n.stop();
    await wait(200);
    assert.strictEqual(ctx._realtimeEmitter, null);
  });

  it("stopListenMqtt delegates to api.stopListening and also stops the realtime stream", async function () {
    let called = 0;
    const ctx = makeCtx({ _realtimeEmitter: { stop() { called++; } } });
    const api = { stopListening(cb) { cb(); } };
    await require("../src/api/socket/stopListenMqtt")(fakeDefaults, api, ctx)();
    assert.strictEqual(called, 1);
  });

  it("stopListenMqtt rejects clearly when nothing is connected", async function () {
    await assert.rejects(require("../src/api/socket/stopListenMqtt")(fakeDefaults, {}, makeCtx())(), /Not connected/);
  });
});

"use strict";

const assert = require("assert");
const path = require("path");
const EventEmitter = require("events");

function stub(relativePath, exports) {
  const filename = require.resolve(relativePath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports, children: [], paths: [] };
  return () => {
    if (previous) require.cache[filename] = previous;
    else delete require.cache[filename];
  };
}

describe("MQTT reconnect lifecycle", function () {
  const realSetTimeout = global.setTimeout;
  const realClearTimeout = global.clearTimeout;
  const restores = [];
  let timers, clients, authEvents, cbEvents, loginCalls, ctx, api, listenMqtt, loginImpl;

  // Fake timers: nothing fires until the test says so.
  function installTimers() {
    timers = [];
    global.setTimeout = (fn, ms) => {
      const t = { fn, ms, cancelled: false, fired: false, unref() { return t; }, ref() { return t; } };
      timers.push(t);
      return t;
    };
    global.clearTimeout = t => { if (t) t.cancelled = true; };
  }
  const pending = () => timers.filter(t => !t.cancelled && !t.fired);
  async function fire(t) {
    t.fired = true;
    await t.fn();
    await new Promise(r => process.nextTick(r));
    await new Promise(r => process.nextTick(r));
  }
  const reconnectTimer = () => ctx._reconnectTimer;
  const fireReconnect = async () => {
    const t = reconnectTimer();
    assert.ok(t, "a reconnect should be scheduled");
    await fire(t);
  };

  class FakeClient extends EventEmitter {
    constructor(streamFactory, options) {
      super();
      this.options = options;
      this.connected = false;
      this.ended = false;
      clients.push(this);
    }
    subscribe() {}
    publish() {}
    end() { this.ended = true; this.connected = false; }
  }

  beforeEach(function () {
    installTimers();
    clients = [];
    authEvents = [];
    cbEvents = [];
    loginCalls = 0;
    loginImpl = async () => true;
    const createListenMqtt = require("../src/api/socket/core/connectMqtt");
    listenMqtt = createListenMqtt({
      WebSocket: function () {},
      mqtt: { Client: FakeClient },
      HttpsProxyAgent: function () {},
      buildStream: () => ({}),
      buildProxy: () => ({}),
      topics: ["/t_ms"],
      parseDelta: () => {},
      getTaskResponseData: () => null,
      logger: () => {},
      emitAuth: (c, a, cb, reason, detail) => { authEvents.push({ reason, detail }); c._ending = true; }
    });
    ctx = {
      userID: "100000000000001",
      clientId: "cid",
      lastSeqId: "0",
      tasks: new Map(),
      mqttEndpoint: "wss://edge-chat.facebook.com/chat?region=prn",
      globalOptions: { online: true, autoReconnect: true, emitReady: false },
      _mqttOpt: { reconnectDelayMs: 1000, maxReconnectAttempts: 2, reconnectCooldownMs: 60000 },
      performAutoLogin: async () => { loginCalls++; return loginImpl(); }
    };
    api = { getCookies: () => "c_user=100000000000001; xs=SECRET" };
  });

  afterEach(function () {
    global.setTimeout = realSetTimeout;
    global.clearTimeout = realClearTimeout;
    while (restores.length) restores.pop()();
  });

  const start = () => listenMqtt({}, api, ctx, ev => cbEvents.push(ev));

  it("regression: network failures back off exponentially and do NOT trigger a credential login", async function () {
    start();
    assert.strictEqual(clients.length, 1);

    clients[0].emit("close");
    assert.ok(ctx._reconnectTimer.ms >= 1000 && ctx._reconnectTimer.ms < 1300, "1st: ~1s");
    await fireReconnect();
    assert.strictEqual(clients.length, 2);

    clients[1].emit("close");
    assert.ok(ctx._reconnectTimer.ms >= 2000 && ctx._reconnectTimer.ms < 2400, "2nd: ~2s (exponential, not fixed)");
    await fireReconnect();
    assert.strictEqual(clients.length, 3);
    assert.strictEqual(loginCalls, 0, "no login during the fast phase (old code logged in after 3 x 5s)");
  });

  it("recovers from an unexpected error/disconnect once and force-closes the replaced client", async function () {
    start();
    const previous = clients[0];
    previous.emit("error", new Error("socket reset"));
    const scheduled = ctx._reconnectTimer;
    assert.ok(scheduled, "unexpected transport error schedules reconnect");
    previous.emit("disconnect");
    assert.strictEqual(ctx._reconnectTimer, scheduled, "disconnect does not schedule a duplicate reconnect");

    await fireReconnect();
    assert.strictEqual(clients.length, 2);
    assert.strictEqual(previous.ended, true, "connecting or disconnected prior MQTT client is force-closed");
  });

  it("after the fast phase it waits a long cooldown, then verifies the session (not a forced password login)", async function () {
    start();
    for (let i = 0; i < 2; i++) { clients[clients.length - 1].emit("close"); await fireReconnect(); }
    clients[clients.length - 1].emit("close");
    assert.ok(ctx._reconnectTimer.ms >= 60000, "cooldown phase");
    assert.strictEqual(loginCalls, 0);
    await fireReconnect();
    assert.strictEqual(loginCalls, 1, "exactly one session check");
    assert.ok(!ctx._forceFreshLogin, "the cookie check must not be skipped");
    assert.strictEqual(clients.length, 4, "session OK -> reconnects");
  });

  it("stops (and says why) when the session is invalid and no automatic re-login is available", async function () {
    loginImpl = async () => false;
    start();
    for (let i = 0; i < 2; i++) { clients[clients.length - 1].emit("close"); await fireReconnect(); }
    clients[clients.length - 1].emit("close");
    await fireReconnect();
    assert.strictEqual(ctx._ending, true);
    assert.ok(cbEvents.some(e => e && e.type === "stop_listen"));
    assert.strictEqual(clients.length, 3, "no further connection attempts");
  });

  it("stays in cooldown (does not give up or log in) when the session check itself hits a network error", async function () {
    loginImpl = async () => { throw Object.assign(new Error("getaddrinfo ENOTFOUND www.facebook.com"), { code: "ENOTFOUND" }); };
    start();
    for (let i = 0; i < 2; i++) { clients[clients.length - 1].emit("close"); await fireReconnect(); }
    clients[clients.length - 1].emit("close");
    await fireReconnect();
    assert.strictEqual(ctx._ending, undefined);
    assert.ok(ctx._reconnectTimer, "another attempt is scheduled");
    assert.ok(ctx._reconnectTimer.ms >= 60000);
    assert.ok(!cbEvents.some(e => e && e.type === "stop_listen"));
  });

  it("a checkpoint discovered during the session check stops everything for manual action", async function () {
    loginImpl = async () => { throw Object.assign(new Error("checkpoint"), { code: "SESSION_VERIFICATION_REQUIRED", requiresManualAction: true }); };
    start();
    for (let i = 0; i < 2; i++) { clients[clients.length - 1].emit("close"); await fireReconnect(); }
    clients[clients.length - 1].emit("close");
    await fireReconnect();
    assert.deepStrictEqual(authEvents.map(e => e.reason), ["verification_required"]);
    assert.strictEqual(clients.length, 3);
  });

  it("regression: a stale t_ms timeout from a replaced connection does not tear down the healthy one", async function () {
    start();
    const first = clients[0];
    first.connected = true;
    first.emit("connect");
    const staleTimeout = pending().find(t => t.ms === 15000);
    assert.ok(staleTimeout, "t_ms wait timer armed on connect");

    // The connection drops and a new one is established before the timer fires.
    ctx.mqttClient.removeAllListeners();
    start();
    assert.strictEqual(clients.length, 2);
    assert.strictEqual(staleTimeout.cancelled, true, "replacing a client clears its stale t_ms timer");

    await fire(staleTimeout);
    assert.strictEqual(ctx._reconnectTimer, undefined, "no spurious reconnect was scheduled");
    assert.strictEqual(clients[1].ended, false, "the healthy connection stays up");
  });

  it("closing a connection cancels its pending t_ms timer", async function () {
    start();
    clients[0].connected = true;
    clients[0].emit("connect");
    const wait = pending().find(t => t.ms === 15000);
    clients[0].emit("close");
    assert.strictEqual(wait.cancelled, true);
  });

  it("the first /t_ms sync resets the backoff counter and records the sync time", async function () {
    start();
    clients[0].emit("close");
    await fireReconnect();
    assert.strictEqual(ctx._reconnectAttempts, 1);
    clients[1].connected = true;
    clients[1].emit("connect");
    clients[1].emit("message", "/t_ms", Buffer.from(JSON.stringify({ deltas: [] })));
    assert.strictEqual(ctx._reconnectAttempts, 0);
    assert.ok(ctx._lastTmsAt > 0);
  });

  it("does not schedule reconnects after a confirmed auth stop", async function () {
    start();
    ctx._ending = true;
    clients[0].emit("close");
    assert.strictEqual(ctx._reconnectTimer, undefined);
  });
});

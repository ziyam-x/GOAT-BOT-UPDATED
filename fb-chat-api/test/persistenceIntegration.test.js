"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

function stub(relativePath, exports) {
  const filename = require.resolve(relativePath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports, children: [], paths: [] };
  return () => {
    if (previous) require.cache[filename] = previous;
    else delete require.cache[filename];
  };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SECRET = "SUPERSECRETVALUE123";
const goodState = (xs = SECRET) => [
  { key: "c_user", value: "100000000000001", domain: ".facebook.com", path: "/" },
  { key: "xs", value: xs, domain: ".facebook.com", path: "/" },
  { key: "datr", value: "d" + SECRET, domain: ".facebook.com", path: "/" },
  { key: "sb", value: "s" + SECRET, domain: ".facebook.com", path: "/" },
  { key: "fr", value: "f" + SECRET, domain: ".facebook.com", path: "/" },
  { key: "locale", value: "en_US", domain: ".facebook.com", path: "/" }
];

describe("enableAutoSaveAppState", function () {
  let dir;
  const restores = [];
  beforeEach(function () {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "fcanx-auto-"));
    restores.push(stub("../func/logger", () => {}));
  });
  afterEach(function () {
    while (restores.length) restores.pop()();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("regression: actually saves the appstate (7.6.7 skipped every save because getAppState() returns an array)", async function () {
    const file = path.join(dir, "appstate.json");
    const api = { getAppState: () => goodState() };
    const disable = require("../src/api/action/enableAutoSaveAppState")({}, api, {})({ filePath: file, interval: 20, saveOnLogin: false });
    await sleep(120);
    disable();
    assert.ok(fs.existsSync(file), "appstate.json was written");
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, "utf8")), goodState());
    if (process.platform !== "win32") assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  });

  it("never replaces a good file with an incomplete session", async function () {
    const file = path.join(dir, "appstate.json");
    fs.writeFileSync(file, JSON.stringify(goodState()));
    const api = { getAppState: () => [{ key: "locale", value: "en_US" }] };
    const disable = require("../src/api/action/enableAutoSaveAppState")({}, api, {})({ filePath: file, interval: 20, saveOnLogin: false });
    await sleep(100);
    disable();
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, "utf8")), goodState());
  });
});

describe("sessionGuard", function () {
  let dir, guardFactory, api;
  const restores = [];
  beforeEach(function () {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "fcanx-guard-"));
    restores.push(stub("../src/utils/logger", { info() {}, warn() {}, error() {}, success() {}, debug() {} }));
    delete require.cache[require.resolve("../src/api/messaging/sessionGuard.js")];
    guardFactory = require("../src/api/messaging/sessionGuard.js");
    api = { state: goodState(), getAppState() { return this.state; }, sendMessage: () => Promise.resolve() };
  });
  afterEach(function () {
    while (restores.length) restores.pop()();
    delete require.cache[require.resolve("../src/api/messaging/sessionGuard.js")];
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("saves privately and atomically, keeps a .bak, and refuses invalid states", async function () {
    const file = path.join(dir, "appstate.json");
    const guard = guardFactory({}, api, {})(file, { interval: 0 });
    assert.strictEqual(await api.saveSession(), true);
    if (process.platform !== "win32") assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);

    api.state = goodState("ROTATEDXS");
    assert.strictEqual(await api.saveSession(), true);
    assert.strictEqual(JSON.parse(fs.readFileSync(file + ".bak", "utf8")).find(c => c.key === "xs").value, SECRET);

    api.state = [{ key: "c_user", value: "1" }];
    assert.strictEqual(await api.saveSession(), false);
    assert.strictEqual(JSON.parse(fs.readFileSync(file, "utf8")).find(c => c.key === "xs").value, "ROTATEDXS");
    assert.deepStrictEqual(fs.readdirSync(dir).filter(n => n.endsWith(".tmp")), []);
    guard.stop();
  });

  it("restores a valid backup but refuses to restore a broken one", async function () {
    const file = path.join(dir, "appstate.json");
    const guard = guardFactory({}, api, {})(file, { interval: 0 });
    await api.saveSession();
    api.state = goodState("V2");
    await api.saveSession();
    assert.strictEqual(guard.restore(), true);
    assert.strictEqual(JSON.parse(fs.readFileSync(file, "utf8")).find(c => c.key === "xs").value, SECRET);
    fs.writeFileSync(file + ".bak", JSON.stringify([{ key: "x", value: "y" }]));
    assert.strictEqual(guard.restore(), false);
    guard.stop();
  });
});

describe("getSessionDiagnostics", function () {
  const toughLike = (key, value, expires) => ({ key, value, domain: ".facebook.com", path: "/", expires, hostOnly: false });
  const mk = ctxOverrides => {
    const future = new Date(Date.now() + 90 * 86400000);
    const past = new Date(Date.now() - 86400000);
    const ctx = Object.assign({
      userID: "100000000000001",
      loggedIn: true,
      jar: {
        getCookiesSync: () => [
          toughLike("c_user", "100000000000001", future),
          toughLike("xs", SECRET, future),
          toughLike("datr", "d" + SECRET, past),
          toughLike("sb", "s" + SECRET, "Infinity")
        ]
      }
    }, ctxOverrides);
    return require("../src/api/action/getSessionDiagnostics")({}, {}, ctx)();
  };

  it("reports health without leaking any cookie value, token or full user id", function () {
    const d = mk({});
    const text = JSON.stringify(d);
    assert.ok(!text.includes(SECRET), "no cookie value in the report");
    assert.ok(!text.includes("100000000000001"), "only a UID tail is shown");
    assert.strictEqual(d.account.uid, "…0001");
    assert.deepStrictEqual(d.cookies.present, { c_user: true, xs: true, datr: true, sb: true, fr: false });
    assert.strictEqual(d.cookies.total, 4);
    assert.strictEqual(d.cookies.persistent, 3);
    assert.strictEqual(d.cookies.session, 1);
    assert.strictEqual(d.cookies.expired, 1);
    assert.ok(d.cookies.xsExpiresAt);
    assert.strictEqual(d.cookies.soonestExpiry.name, "datr");
  });

  it("includes connection, limiter and last-error state", function () {
    const { AttemptLimiter } = require("../src/api/socket/core/reconnectPolicy");
    const limiter = new AttemptLimiter(2, 3600000);
    limiter.tryAcquire();
    const d = mk({
      mqttClient: { connected: true },
      _reconnectAttempts: 3,
      _lastTmsAt: Date.now(),
      _credLoginLimiter: limiter,
      _sessionEnforcement: true,
      _lastError: { category: "rate_limited", code: "rate_limited", status: 429, at: Date.now() }
    });
    assert.strictEqual(d.mqtt.connected, true);
    assert.strictEqual(d.mqtt.reconnectAttempts, 3);
    assert.strictEqual(d.session.credentialLoginsLastHour, 1);
    assert.strictEqual(d.session.manualActionRequired, true);
    assert.strictEqual(d.lastError.category, "rate_limited");
  });

  it("does not throw on an empty or missing jar", function () {
    assert.doesNotThrow(() => mk({ jar: null }));
    assert.strictEqual(mk({ jar: {} }).cookies.total, 0);
  });
});

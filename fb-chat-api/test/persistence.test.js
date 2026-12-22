"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { parseCookieExpiry, isExpired, parseCookiePairs } = require("../src/utils/cookieExpiry");
const store = require("../src/utils/appStateStore");

const DAY = 86400 * 1000;

// The heuristic that shipped in 7.6.7 (module/loginHelper.js setJarCookies).
function legacyExpiry(expirationDate) {
  const now = Date.now();
  const oneYearInMs = 365 * 24 * 60 * 60 * 1000;
  return expirationDate < (now + oneYearInMs) / 1000
    ? new Date(expirationDate * 1000)
    : new Date(expirationDate);
}

describe("cookie expiry parsing", function () {
  it("regression: a 400-day cookie (Chrome's cap, e.g. datr) was read as 1970 by the old heuristic", function () {
    const secs = (Date.now() + 400 * DAY) / 1000;
    assert.ok(legacyExpiry(secs).getFullYear() < 1980, "old behaviour: dropped as already expired");
    const d = parseCookieExpiry(secs);
    assert.ok(d.getTime() > Date.now() + 399 * DAY && d.getTime() < Date.now() + 401 * DAY);
    assert.strictEqual(isExpired(d), false);
  });

  it("reads epoch seconds, epoch milliseconds, ISO strings, Dates and numeric strings", function () {
    const target = Date.now() + 30 * DAY;
    for (const input of [target / 1000, target, new Date(target).toISOString(), new Date(target), String(Math.floor(target / 1000))]) {
      const d = parseCookieExpiry(input);
      assert.ok(d && Math.abs(d.getTime() - target) < 2000, `bad parse for ${String(input)}`);
    }
  });

  it("treats session / unknown values as no expiry", function () {
    for (const input of [undefined, null, "", "Infinity", Infinity, -1, 0, "garbage", NaN]) {
      assert.strictEqual(parseCookieExpiry(input), null, `input ${String(input)}`);
    }
  });

  it("detects expired cookies", function () {
    assert.strictEqual(isExpired(parseCookieExpiry((Date.now() - DAY) / 1000)), true);
  });

  it("regression: cookie values containing '=' survive string parsing", function () {
    const old = "a=b=c".split("=");
    assert.strictEqual(old[1], "b", "old split('=') truncated the value");
    assert.deepStrictEqual(parseCookiePairs("Cookie: fr=abc==; xs=1%3A2 ; empty=; =novalue; ok=\"q\""), [
      ["fr", "abc=="],
      ["xs", "1%3A2"],
      ["empty", ""],
      ["ok", "q"]
    ]);
  });
});

describe("appState store", function () {
  let dir;
  const cookies = (xs = "XS1", extra = 6) => [
    { key: "c_user", value: "100000000000001" },
    { key: "xs", value: xs },
    ...Array.from({ length: extra }, (_, i) => ({ key: "k" + i, value: "v" + i }))
  ];

  beforeEach(function () {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "fcanx-store-"));
  });
  afterEach(function () {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("regression: the legacy { appState: [] } wrapper and plain arrays are both understood (auto-save used to skip every plain array)", function () {
    const state = cookies();
    // old enableAutoSaveAppState check:
    assert.ok(!state.appState, "plain array has no .appState, so the old check always skipped the save");
    assert.ok(store.isValidAppState(state));
    assert.ok(store.isValidAppState({ appState: state }));
  });

  it("rejects incomplete sessions", function () {
    assert.strictEqual(store.isValidAppState([]), false);
    assert.strictEqual(store.isValidAppState(cookies().filter(c => c.key !== "xs")), false);
    assert.strictEqual(store.isValidAppState(cookies("", 6)), false);
    assert.strictEqual(store.isValidAppState(cookies("X", 1)), false);
    assert.strictEqual(store.isValidAppState(null), false);
  });

  it("writes atomically with owner-only permissions and leaves no temp files", function () {
    const f = path.join(dir, "appstate.json");
    const r = store.saveAppStateToFile(f, cookies());
    assert.strictEqual(r.saved, true);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(f, "utf8")), cookies());
    if (process.platform !== "win32") assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
    assert.deepStrictEqual(fs.readdirSync(dir).filter(n => n.endsWith(".tmp")), []);
  });

  it("never overwrites a good file with an invalid state", function () {
    const f = path.join(dir, "appstate.json");
    store.saveAppStateToFile(f, cookies());
    const r = store.saveAppStateToFile(f, [{ key: "c_user", value: "1" }]);
    assert.strictEqual(r.saved, false);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(f, "utf8")), cookies());
  });

  it("keeps a .bak of the previous good state", function () {
    const f = path.join(dir, "appstate.json");
    store.saveAppStateToFile(f, cookies("OLD"));
    store.saveAppStateToFile(f, cookies("NEW"));
    assert.strictEqual(JSON.parse(fs.readFileSync(f + ".bak", "utf8")).find(c => c.key === "xs").value, "OLD");
    assert.strictEqual(JSON.parse(fs.readFileSync(f, "utf8")).find(c => c.key === "xs").value, "NEW");
  });

  it("blocks a truncated capture of the same session but allows a rotated session", function () {
    const f = path.join(dir, "appstate.json");
    store.saveAppStateToFile(f, cookies("S", 20));
    assert.strictEqual(store.saveAppStateToFile(f, cookies("S", 5)).reason, "possible_truncation");
    assert.strictEqual(store.saveAppStateToFile(f, cookies("ROTATED", 5)).saved, true);
  });

  it("a corrupt existing file does not block saving a valid state", function () {
    const f = path.join(dir, "appstate.json");
    fs.writeFileSync(f, "{not json");
    assert.strictEqual(store.saveAppStateToFile(f, cookies()).saved, true);
  });
});

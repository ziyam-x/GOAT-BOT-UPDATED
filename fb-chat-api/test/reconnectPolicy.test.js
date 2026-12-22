"use strict";

const assert = require("assert");
const { nextReconnect, AttemptLimiter } = require("../src/api/socket/core/reconnectPolicy");

describe("reconnect pacing", function () {
  const zero = () => 0;

  it("regression: old behaviour was a fixed 5s gap and a forced credential login after 3 tries (~15s)", function () {
    // 7.6.7: RECONNECT_INTERVAL_MS = 5000 for every attempt, RECONNECT_CHECKS = 3.
    const oldTotalBeforeCredentialLogin = 3 * 5000;
    assert.strictEqual(oldTotalBeforeCredentialLogin, 15000);
    let total = 0;
    for (let a = 1; a <= 5; a++) total += nextReconnect(a, {}, zero).delayMs;
    assert.ok(total >= 5000 + 10000 + 20000 + 40000 + 80000 - 1, "new fast phase spans minutes, not seconds");
  });

  it("backs off exponentially and caps", function () {
    assert.deepStrictEqual([1, 2, 3, 4, 5].map(a => nextReconnect(a, {}, zero).delayMs), [5000, 10000, 20000, 40000, 80000]);
    assert.strictEqual(nextReconnect(5, { maxMs: 30000 }, zero).delayMs, 30000);
  });

  it("adds bounded jitter", function () {
    const d = nextReconnect(1, {}, () => 0.999).delayMs;
    assert.ok(d > 5000 && d <= 5000 + 1000);
  });

  it("falls to a slow cooldown (never gives up) and asks for a session check", function () {
    const r = nextReconnect(6, {}, zero);
    assert.strictEqual(r.phase, "cooldown");
    assert.strictEqual(r.delayMs, 5 * 60 * 1000);
    assert.strictEqual(r.checkSession, true);
    assert.strictEqual(nextReconnect(500, {}, zero).phase, "cooldown");
    assert.strictEqual(nextReconnect(3, {}, zero).checkSession, false);
  });

  it("tolerates bad input", function () {
    assert.strictEqual(nextReconnect(0, {}, zero).delayMs, 5000);
    assert.strictEqual(nextReconnect(-4, {}, zero).delayMs, 5000);
  });
});

describe("credential-login limiter", function () {
  it("allows N per window, then refuses until the oldest slot expires", function () {
    const l = new AttemptLimiter(2, 3600000);
    assert.strictEqual(l.tryAcquire(0), true);
    assert.strictEqual(l.tryAcquire(1000), true);
    assert.strictEqual(l.tryAcquire(2000), false);
    assert.strictEqual(l.retryInMs(2000), 3600000 - 2000);
    assert.strictEqual(l.tryAcquire(3600001), true);
    assert.strictEqual(l.retryInMs(3600001), 0 + (l.stamps.length >= 2 ? l.stamps[0] + 3600000 - 3600001 : 0));
  });

  it("a refused attempt does not consume a slot", function () {
    const l = new AttemptLimiter(1, 1000);
    assert.strictEqual(l.tryAcquire(0), true);
    for (let i = 0; i < 5; i++) assert.strictEqual(l.tryAcquire(10), false);
    assert.strictEqual(l.tryAcquire(1001), true);
  });
});

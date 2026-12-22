"use strict";

const assert = require("assert");
const { requestWithRetry } = require("../src/utils/request/retry");

function response(status, method = "get") {
  return { status, config: { url: "https://example.invalid/test", method } };
}

describe("requestWithRetry resolved HTTP responses", function () {
  it("surfaces 429 once and emits rateLimit without retrying", async function () {
    let calls = 0;
    const events = [];
    const ctx = { _emitter: { emit: (...args) => events.push(args) } };
    const result = await requestWithRetry(async () => { calls++; return response(429); }, 3, 1, ctx);
    assert.strictEqual(calls, 1);
    assert.strictEqual(result.status, 429);
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0][0], "rateLimit");
  });

  it("retries a resolved 5xx response for an idempotent request", async function () {
    let calls = 0;
    const result = await requestWithRetry(async () => {
      calls++;
      return response(calls === 1 ? 500 : 200);
    }, 3, 1);
    assert.strictEqual(calls, 2);
    assert.strictEqual(result.status, 200);
  });

  it("does not replay a resolved 500 for a non-idempotent POST", async function () {
    let calls = 0;
    const result = await requestWithRetry(async () => { calls++; return response(500, "post"); }, 3, 1, null, { idempotent: false });
    assert.strictEqual(calls, 1);
    assert.strictEqual(result.status, 500);
  });

  it("does not replay a resolved 503 POST without explicit opt-in", async function () {
    let calls = 0;
    const result = await requestWithRetry(async () => { calls++; return response(503, "post"); }, 3, 1, null, { idempotent: false });
    assert.strictEqual(calls, 1);
    assert.strictEqual(result.status, 503);
  });

  it("retries a resolved 503 POST only with explicit opt-in", async function () {
    let calls = 0;
    const result = await requestWithRetry(async () => {
      calls++;
      return response(calls === 1 ? 503 : 200, "post");
    }, 3, 1, null, { idempotent: false, retryOn503: true });
    assert.strictEqual(calls, 2);
    assert.strictEqual(result.status, 200);
  });

  it("does not replay multipart operations on 503", async function () {
    let calls = 0;
    const result = await requestWithRetry(async () => { calls++; return response(503, "post"); }, 3, 1, null, { idempotent: false, retryOn503: false, multipart: true });
    assert.strictEqual(calls, 1);
    assert.strictEqual(result.status, 503);
  });

  it("does not replay multipart operations after an apparent pre-send network failure", async function () {
    let calls = 0;
    const error = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    await assert.rejects(
      requestWithRetry(async () => { calls++; throw error; }, 3, 1, null, { idempotent: false, multipart: true }),
      e => e === error
    );
    assert.strictEqual(calls, 1);
  });
});

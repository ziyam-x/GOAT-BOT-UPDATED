"use strict";

const assert = require("assert");
const { decideRetry, parseRetryAfter, backoffMs } = require("../src/utils/request/retryPolicy");
const { encodeFormBody } = require("../src/utils/request/formBody");
const { classifyError, tagError, CATEGORIES } = require("../src/utils/errorClassifier");

describe("retry policy", function () {
  const noJitter = () => 0;

  it("never auto-retries 429 and surfaces Retry-After", function () {
    const d = decideRetry({ method: "GET", status: 429, retryAfterMs: 12000 });
    assert.deepStrictEqual([d.retry, d.delayMs, d.reason], [false, 12000, "rate_limited"]);
  });

  it("retries 5xx GETs with exponential backoff up to the cap", function () {
    assert.strictEqual(decideRetry({ method: "GET", status: 500, retryCount: 0, rng: noJitter }).delayMs, 1500);
    assert.strictEqual(decideRetry({ method: "GET", status: 500, retryCount: 2, rng: noJitter }).delayMs, 4000);
    assert.strictEqual(backoffMs(9, noJitter), 10000);
    assert.strictEqual(decideRetry({ method: "GET", status: 502, retryCount: 5 }).reason, "max_retries");
  });

  it("does not replay non-idempotent POSTs (duplicate-send risk) except on 503", function () {
    for (const status of [500, 502, 504]) {
      const d = decideRetry({ method: "POST", status, rng: noJitter });
      assert.strictEqual(d.retry, false);
      assert.strictEqual(d.reason, "non_idempotent");
    }
    assert.strictEqual(decideRetry({ method: "POST", status: 503, rng: noJitter }).retry, true);
  });

  it("never replays multipart uploads", function () {
    assert.strictEqual(decideRetry({ method: "POST", status: 503, isMultipart: true }).reason, "multipart_not_replayable");
  });

  it("does not retry 4xx/2xx", function () {
    for (const status of [200, 400, 403, 404]) assert.strictEqual(decideRetry({ method: "GET", status }).retry, false);
  });

  it("parses Retry-After seconds and HTTP dates, clamped", function () {
    assert.strictEqual(parseRetryAfter("30"), 30000);
    assert.strictEqual(parseRetryAfter("999999"), 5 * 60 * 1000);
    const now = Date.parse("2026-12-08T00:00:00Z");
    assert.strictEqual(parseRetryAfter("Tue, 08 Dec 2026 00:01:00 GMT", now), 60000);
    assert.strictEqual(parseRetryAfter("Mon, 07 Dec 2026 00:00:00 GMT", now), 0);
    assert.strictEqual(parseRetryAfter("soon"), undefined);
    assert.strictEqual(parseRetryAfter(undefined), undefined);
  });
});

describe("form body encoding", function () {
  it("regression: a replayed (already serialised) string body is no longer turned into an empty body", function () {
    // Mirrors the old post(): only `typeof form === 'object'` was encoded.
    const oldEncode = form => {
      const p = new URLSearchParams();
      if (form && typeof form === "object") for (const k of Object.keys(form)) p.append(k, String(form[k]));
      return p.toString();
    };
    const replay = "fb_dtsg=AQH%3A1&message_body=hi&client=mercury";
    assert.strictEqual(oldEncode(replay), "", "old behaviour: empty body on retry");
    assert.strictEqual(encodeFormBody(replay).data, replay);
    assert.strictEqual(encodeFormBody(replay, "application/x-www-form-urlencoded").contentType, "application/x-www-form-urlencoded");
  });

  it("encodes objects, pair lists, arrays and nested objects like before", function () {
    const { data } = encodeFormBody({
      a: 1,
      b: true,
      c: [["x", 1], ["y", 2]],
      d: ["p", "q"],
      e: { k: "v" },
      f: undefined
    });
    const p = new URLSearchParams(data);
    assert.strictEqual(p.get("a"), "1");
    assert.strictEqual(p.get("b"), "true");
    assert.strictEqual(p.get("c[x]"), "1");
    assert.strictEqual(p.get("c[y]"), "2");
    assert.deepStrictEqual(p.getAll("d"), ["p", "q"]);
    assert.strictEqual(p.get("e"), '{"k":"v"}');
    assert.strictEqual(p.get("f"), "");
  });

  it("handles JSON content type and URLSearchParams / Buffer passthrough", function () {
    assert.strictEqual(encodeFormBody({ a: 1 }, "application/json").data, '{"a":1}');
    assert.strictEqual(encodeFormBody('{"a":1}', "application/json").data, '{"a":1}');
    assert.strictEqual(encodeFormBody(new URLSearchParams({ z: "1" })).data, "z=1");
    assert.ok(Buffer.isBuffer(encodeFormBody(Buffer.from("x=1")).data));
    assert.strictEqual(encodeFormBody(null).data, "");
  });
});

describe("error classification", function () {
  const cat = e => classifyError(e).category;

  it("maps HTTP statuses", function () {
    assert.strictEqual(cat({ statusCode: 429 }), CATEGORIES.RATE);
    assert.strictEqual(classifyError({ statusCode: 429, retryAfterMs: 5000 }).retryAfterMs, 5000);
    assert.strictEqual(cat({ statusCode: 503 }), CATEGORIES.SERVER);
    assert.strictEqual(cat({ statusCode: 401 }), CATEGORIES.AUTH);
    assert.strictEqual(cat({ statusCode: 418 }), CATEGORIES.CLIENT);
  });

  it("separates auth expiry, enforcement and blocked logins", function () {
    assert.strictEqual(cat({ error: "Not logged in." }), CATEGORIES.AUTH);
    assert.strictEqual(cat({ error: "login_blocked" }), CATEGORIES.BLOCKED);
    assert.strictEqual(cat({ errorSummary: "Checkpoint verification required" }), CATEGORIES.VERIFICATION);
    assert.strictEqual(classifyError({ error: "login_blocked" }).retryable, false);
  });

  it("treats transport failures as retryable network errors", function () {
    assert.strictEqual(cat(new Error("connect ETIMEDOUT 1.2.3.4:443")), CATEGORIES.NETWORK);
    assert.strictEqual(classifyError({ code: "ECONNRESET", message: "socket hang up" }).retryable, true);
  });

  it("flags unparseable responses and unknowns", function () {
    assert.strictEqual(cat({ message: "JSON.parse error. Check the `detail` property on this error." }), CATEGORIES.PARSE);
    assert.strictEqual(cat(new Error("something odd")), CATEGORIES.UNKNOWN);
    assert.strictEqual(cat(null), CATEGORIES.UNKNOWN);
  });

  it("tagError annotates the error object and is idempotent", function () {
    const e = tagError(Object.assign(new Error("x"), { statusCode: 429 }));
    assert.strictEqual(e.category, CATEGORIES.RATE);
    assert.strictEqual(e.retryable, false);
    assert.strictEqual(tagError(e).category, CATEGORIES.RATE);
  });
});

"use strict";

const assert = require("assert");
const path = require("path");

// ---- helpers --------------------------------------------------------------
function stub(relativePath, exports) {
  const filename = require.resolve(relativePath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports, children: [], paths: [] };
  return () => {
    if (previous) require.cache[filename] = previous;
    else delete require.cache[filename];
  };
}

function freshRequire(absPath) {
  delete require.cache[absPath];
  return require(absPath);
}

describe("parseAndCheckLogin retry / rate-limit behaviour", function () {
  const restores = [];
  let parseAndCheckLogin;
  let events;
  let loggerMessages;
  let ctx;
  let calls;
  let http;

  const res = (status, extra = {}) => ({
    status,
    data: extra.data !== undefined ? extra.data : "",
    headers: extra.headers || {},
    config: Object.assign({ url: "https://www.facebook.com/api/x", method: "get", headers: {} }, extra.config)
  });

  beforeEach(function () {
    loggerMessages = [];
    restores.push(stub("../func/logger", message => loggerMessages.push(String(message))));
    // Real helpers, but no real waiting between retries.
    const realHelpers = require("../src/utils/loginParser/helpers");
    restores.push(stub("../src/utils/loginParser/helpers", Object.assign({}, realHelpers, { delay: () => Promise.resolve() })));
    parseAndCheckLogin = freshRequire(path.resolve(__dirname, "../src/utils/loginParser/parseAndCheckLogin.js")).parseAndCheckLogin;
    events = [];
    calls = { get: 0, post: 0, postFormData: 0, lastPostBody: undefined };
    ctx = {
      jar: {},
      globalOptions: {},
      _emitter: { emit: (name, payload) => events.push({ name, payload }) }
    };
    http = {
      get: async () => { calls.get++; return res(500); },
      post: async (url, jar, body) => { calls.post++; calls.lastPostBody = body; return res(500, { config: { method: "post" } }); },
      postFormData: async () => { calls.postFormData++; return res(500); }
    };
  });

  afterEach(function () {
    while (restores.length) restores.pop()();
    delete require.cache[path.resolve(__dirname, "../src/utils/loginParser/parseAndCheckLogin.js")];
  });

  it("429: does not retry, classifies as rate_limited, exposes Retry-After and emits an event", async function () {
    await assert.rejects(
      parseAndCheckLogin(ctx, http)(res(429, { headers: { "retry-after": "42" } })),
      e => e.category === "rate_limited" && e.retryAfterMs === 42000 && e.statusCode === 429 && e.retryable === false
    );
    assert.deepStrictEqual([calls.get, calls.post], [0, 0], "no request was re-sent");
    assert.ok(events.some(ev => ev.name === "rateLimit" && ev.payload.retryAfterMs === 42000));
    assert.strictEqual(ctx._lastError.category, "rate_limited");
  });

  it("sanitizes credentials, query strings, and IDs in HTTP 404 errors and logs", async function () {
    const missing = res(404, {
      config: { url: "https://user:password@www.facebook.com/ajax/12345678?access_token=private", method: "get" }
    });
    await assert.rejects(parseAndCheckLogin(ctx, http)(missing), error => {
      assert.match(error.message, /https:\/\/www\.facebook\.com\/ajax\/<id>/);
      assert.doesNotMatch(error.message, /password|access_token|private/);
      return error.statusCode === 404;
    });
    assert.strictEqual(loggerMessages.length, 1);
    assert.match(loggerMessages[0], /https:\/\/www\.facebook\.com\/ajax\/<id>/);
    assert.doesNotMatch(loggerMessages[0], /password|access_token|private/);
  });

  it("regression: a persistent 5xx on GET causes exactly 5 retries (the old nested catch multiplied requests)", async function () {
    await assert.rejects(parseAndCheckLogin(ctx, http)(res(500)), /Request retry failed/);
    assert.strictEqual(calls.get, 5);
  });

  it("5xx on GET that recovers returns the parsed body", async function () {
    let n = 0;
    http.get = async () => { calls.get++; return ++n < 3 ? res(502) : res(200, { data: '{"ok":true}' }); };
    const out = await parseAndCheckLogin(ctx, http)(res(500));
    assert.deepStrictEqual(out, { ok: true });
    assert.strictEqual(calls.get, 3);
  });

  it("does not replay a POST after 500/502/504 (would duplicate the action)", async function () {
    for (const status of [500, 502, 504]) {
      calls.post = 0;
      await assert.rejects(
        parseAndCheckLogin(ctx, http)(res(status, { config: { method: "post", data: "a=1" } })),
        e => e.retryDecision === "non_idempotent" && e.statusCode === status
      );
      assert.strictEqual(calls.post, 0);
    }
  });

  it("replays a POST after 503 with the original serialised body intact", async function () {
    let n = 0;
    http.post = async (url, jar, body) => {
      calls.post++;
      calls.lastPostBody = body;
      return ++n < 2 ? res(503, { config: { method: "post", data: "fb_dtsg=T&x=1" } }) : res(200, { data: '{"done":1}' });
    };
    const out = await parseAndCheckLogin(ctx, http)(res(503, { config: { method: "post", data: "fb_dtsg=T&x=1" } }));
    assert.deepStrictEqual(out, { done: 1 });
    assert.strictEqual(calls.lastPostBody, "fb_dtsg=T&x=1");
  });

  it("never replays multipart uploads", async function () {
    await assert.rejects(
      parseAndCheckLogin(ctx, http)(res(503, { config: { method: "post", headers: { "content-type": "multipart/form-data; boundary=x" } } })),
      e => e.retryDecision === "multipart_not_replayable"
    );
    assert.deepStrictEqual([calls.post, calls.postFormData], [0, 0]);
  });

  it("a network error during a retry propagates once (classified) instead of re-looping", async function () {
    http.get = async () => { calls.get++; throw Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }); };
    await assert.rejects(parseAndCheckLogin(ctx, http)(res(500)), e => e.category === "network");
    assert.strictEqual(calls.get, 1);
  });

  it("tags login_blocked and unparseable responses", async function () {
    await assert.rejects(
      parseAndCheckLogin(ctx, http)(res(200, { data: '{"error":1357001}' })),
      e => e.category === "login_blocked"
    );
    await assert.rejects(
      parseAndCheckLogin(ctx, http)(res(200, { data: "<html>not json" })),
      e => e.category === "parse"
    );
  });

  it("still passes through normal responses", async function () {
    assert.deepStrictEqual(await parseAndCheckLogin(ctx, http)(res(200, { data: 'for (;;);{"payload":{"a":1}}' })), { payload: { a: 1 } });
  });
});

describe("requestWithRetry (network errors)", function () {
  let requestWithRetry;
  const restores = [];

  beforeEach(function () {
    restores.push(stub("../src/utils/request/client", { delay: () => Promise.resolve(), client: {}, jar: {} }));
    requestWithRetry = freshRequire(path.resolve(__dirname, "../src/utils/request/retry.js")).requestWithRetry;
  });
  afterEach(function () {
    while (restores.length) restores.pop()();
    delete require.cache[path.resolve(__dirname, "../src/utils/request/retry.js")];
  });

  const netErr = code => Object.assign(new Error(code), { code });

  it("regression: a POST that fails with ECONNRESET is NOT re-sent (the server may have processed it)", async function () {
    let n = 0;
    await assert.rejects(requestWithRetry(async () => { n++; throw netErr("ECONNRESET"); }, 3, 1, null, { idempotent: false }), /ECONNRESET/);
    assert.strictEqual(n, 1);
  });

  it("a POST that failed before leaving the machine (DNS, refused) is retried", async function () {
    let n = 0;
    const out = await requestWithRetry(async () => { if (++n < 3) throw netErr("ENOTFOUND"); return "ok"; }, 3, 1, null, { idempotent: false });
    assert.strictEqual(out, "ok");
    assert.strictEqual(n, 3);
  });

  it("GETs keep the old behaviour: ECONNRESET is retried", async function () {
    let n = 0;
    const out = await requestWithRetry(async () => { if (++n < 3) throw netErr("ECONNRESET"); return "ok"; }, 3, 1, null);
    assert.strictEqual(out, "ok");
    assert.strictEqual(n, 3);
  });
});

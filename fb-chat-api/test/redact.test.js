"use strict";

const assert = require("assert");
const { redactString, redactObject, tailUid, safeError, REDACTED } = require("../src/utils/redact");

describe("secret redaction", function () {
  const SECRETS = ["AQHxx_secret_dtsg:1234", "abc123XSsecret%3A1%3A2", "datrSECRET9988", "pw_S3cr3t!"];
  const leaks = s => SECRETS.filter(x => String(s).includes(x));

  it("redacts cookie strings, headers and form bodies", function () {
    const out = redactString(
      "GET / Cookie: c_user=100000000000001; xs=abc123XSsecret%3A1%3A2; datr=datrSECRET9988\n" +
      "body fb_dtsg=AQHxx_secret_dtsg:1234&message=hello&password=pw_S3cr3t!"
    );
    assert.deepStrictEqual(leaks(out), []);
    assert.ok(out.includes("message=hello"), "non-secret fields stay readable");
  });

  it("redacts JSON cookie objects and JSON fields", function () {
    const out = redactString(JSON.stringify([
      { key: "xs", value: "abc123XSsecret%3A1%3A2", domain: ".facebook.com" },
      { key: "locale", value: "en_US" }
    ]) + ' {"password":"pw_S3cr3t!","fb_dtsg":"AQHxx_secret_dtsg:1234"}');
    assert.deepStrictEqual(leaks(out), []);
    assert.ok(out.includes("en_US"));
  });

  it("redacts access tokens", function () {
    assert.ok(!redactString("token EAAGNO4a7r2wBO" + "x".repeat(30)).includes("EAAGNO4a7r2wBO"));
  });

  it("redactObject masks secret keys deeply, handles cookie arrays, errors and cycles", function () {
    const o = { user: "bob", password: SECRETS[3], nested: { cookie: "xs=" + SECRETS[1], note: "fb_dtsg=" + SECRETS[0] } };
    o.self = o;
    o.state = [{ key: "xs", value: SECRETS[1] }, { key: "locale", value: "en_US" }];
    o.cookies = [{ key: "datr", value: SECRETS[2] }];
    o.err = new Error("failed with xs=" + SECRETS[1]);
    const out = redactObject(o);
    assert.deepStrictEqual(leaks(JSON.stringify(out)), []);
    assert.strictEqual(out.user, "bob");
    assert.strictEqual(out.password, REDACTED);
    assert.strictEqual(out.state[0].value, REDACTED, "secret cookie in an array is masked");
    assert.strictEqual(out.state[1].value, "en_US", "non-secret cookie stays readable");
    assert.strictEqual(out.cookies, REDACTED, "a key literally named cookies is masked wholesale");
    assert.strictEqual(out.self, "[Circular]");
  });

  it("passes through empty values and shows only a UID tail", function () {
    assert.strictEqual(redactString(undefined), undefined);
    assert.strictEqual(redactString(""), "");
    assert.strictEqual(tailUid("100000000000001"), "…0001");
    assert.strictEqual(tailUid(""), "");
  });
});

describe("logger wiring", function () {
  const Module = require("module");
  const path = require("path");
  const SECRET = "LEAKME_xs_9f8e7d";

  function captureStream(stream, fn) {
    const orig = stream.write;
    let out = "";
    stream.write = (chunk) => { out += String(chunk); return true; };
    try { fn(); } finally { stream.write = orig; }
    return out;
  }

  it("func/logger never writes cookie/token/password values (chalk and gradient-string stubbed)", function () {
    const passthrough = new Proxy(function () {}, {
      get: (t, prop) => (prop === Symbol.toPrimitive ? () => "" : passthrough),
      apply: () => passthrough
    });
    const origLoad = Module._load;
    Module._load = function (request) {
      if (request === "chalk" || request === "gradient-string") return passthrough;
      return origLoad.apply(this, arguments);
    };
    const loggerPath = path.resolve(__dirname, "../func/logger.js");
    delete require.cache[loggerPath];
    try {
      const logger = require(loggerPath);
      const out = captureStream(process.stderr, () => {
        logger("request failed: Cookie: c_user=1000; xs=" + SECRET + "; datr=abc", "error");
        logger({ toString() { return "x"; } } && "login body fb_dtsg=" + SECRET + "&password=" + SECRET, "warn");
      });
      assert.ok(out.length > 0, "something was logged");
      assert.ok(!out.includes(SECRET), "secret leaked into log output: " + out);
    } finally {
      Module._load = origLoad;
      delete require.cache[loggerPath];
    }
  });

  it("src/utils/logger redacts strings and objects (incl. Error objects that used to print as {})", function () {
    const log = require("../src/utils/logger");
    const lines = [];
    const orig = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = (x) => lines.push(String(x));
    try {
      const fn = log.info || log.warn;
      fn("TEST", "sent Cookie: xs=" + SECRET);
      fn("TEST", { cookie: "xs=" + SECRET, note: "fb_dtsg=" + SECRET });
      (log.error || fn)("TEST", new Error("boom xs=" + SECRET));
    } finally {
      Object.assign(console, orig);
    }
    assert.ok(lines.length >= 3);
    assert.ok(!lines.join("\n").includes(SECRET), lines.join("\n"));
  });
});

describe("safeError", function () {
  it("regression: printing a raw axios-style error leaks the Cookie header; safeError does not", function () {
    const http = require("http");
    const util = require("util");
    return new Promise((resolve, reject) => {
      const srv = http.createServer((q, r) => r.destroy()).listen(0, () => {
        const req = http.request({ port: srv.address().port, headers: { Cookie: "c_user=1000; xs=REALSECRET9" } });
        req.on("error", () => {
          const axiosLike = Object.assign(new Error("socket hang up xs=REALSECRET9"), { code: "ECONNRESET", request: req, config: { url: "http://x/" } });
          try {
            assert.ok(util.inspect(axiosLike).includes("REALSECRET9"), "premise: raw inspect leaks");
            const safe = safeError(axiosLike);
            assert.ok(!safe.includes("REALSECRET9"), safe);
            assert.ok(safe.includes("ECONNRESET") && safe.includes("socket hang up"));
            srv.close();
            resolve();
          } catch (e) { srv.close(); reject(e); }
        });
        req.end();
      });
    });
  });

  it("handles odd inputs", function () {
    assert.strictEqual(safeError(null), "unknown error");
    assert.strictEqual(safeError("plain xs=ABC"), "plain xs=[REDACTED]");
    assert.ok(safeError({ statusCode: 429, error: "rate_limited" }).includes("status=429"));
  });
});

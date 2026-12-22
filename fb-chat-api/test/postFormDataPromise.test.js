"use strict";

const assert = require("assert");

function stub(relativePath, exports) {
  const filename = require.resolve(relativePath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports, children: [], paths: [] };
  return () => {
    if (previous) require.cache[filename] = previous;
    else delete require.cache[filename];
  };
}

describe("postFormData callback and Promise contract", function () {
  let restores = [];
  let createPostFormData;

  beforeEach(function () {
    restores.push(stub("../func/logAdapter", { error() {} }));
    restores.push(stub("../src/utils/format", {
      getType(value) {
        if (typeof value === "function") return value.constructor.name === "AsyncFunction" ? "AsyncFunction" : "Function";
        return Array.isArray(value) ? "Array" : typeof value;
      }
    }));
    restores.push(stub("../src/utils/client", { parseAndCheckLogin: () => value => value }));
    delete require.cache[require.resolve("../src/api/http/postFormData")];
    createPostFormData = require("../src/api/http/postFormData");
  });

  afterEach(function () {
    delete require.cache[require.resolve("../src/api/http/postFormData")];
    while (restores.length) restores.pop()();
  });

  function makeApi(response, rejection) {
    const defaultFuncs = {
      postFormData: () => rejection ? Promise.reject(rejection) : Promise.resolve(response)
    };
    const api = {};
    const ctx = { jar: {} };
    return createPostFormData(defaultFuncs, api, ctx);
  }

  it("settles the Promise and calls the callback on success", async function () {
    const post = makeApi({ ok: true });
    const calls = [];
    const result = await post("/upload", {}, (err, data) => calls.push([err, data]));
    assert.deepStrictEqual(result, { ok: true });
    assert.deepStrictEqual(calls, [[null, { ok: true }]]);
  });

  it("rejects the Promise and calls the callback on failure", async function () {
    const error = new Error("upload failed");
    const post = makeApi(null, error);
    const calls = [];
    await assert.rejects(post("/upload", {}, (err) => calls.push(err)), /upload failed/);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0], error);
  });

  it("supports callback-as-second-argument overload", async function () {
    const post = makeApi({ ok: "overload" });
    let callbackData;
    const result = await post("/upload", (err, data) => { assert.ifError(err); callbackData = data; });
    assert.deepStrictEqual(result, { ok: "overload" });
    assert.deepStrictEqual(callbackData, { ok: "overload" });
  });
});

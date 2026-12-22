"use strict";

const assert = require("assert");
const path = require("path");

function replaceModule(relativePath, exports) {
  const filename = require.resolve(relativePath);
  const previous = require.cache[filename];
  require.cache[filename] = {
    id: filename,
    filename,
    loaded: true,
    exports,
    children: [],
    paths: []
  };
  return () => {
    if (previous) require.cache[filename] = previous;
    else delete require.cache[filename];
  };
}

describe("getUserInfoV2 cover-photo handling", function () {
  it("does not read cover data from private payloads or profile HTML", async function () {
    const restoreLogger = replaceModule("../func/logger", () => {});
    const restoreClient = replaceModule("../src/utils/client.js", {
      parseAndCheckLogin: () => response => response
    });

    let modulePath;
    let previousModule;
    try {
      modulePath = path.resolve(__dirname, "../src/api/users/getUserInfoV2.js");
      previousModule = require.cache[modulePath];
      delete require.cache[modulePath];
      const createGetUserInfoV2 = require(modulePath);
      let htmlRequests = 0;
      const defaultFuncs = {
        post: async () => ({
          data: {
            node: {
              comet_hovercard_renderer: {
                user: {
                  id: "42",
                  name: "Test User",
                  profile_picture: { uri: "https://example.test/avatar.jpg" },
                  cover_photo: { source: { uri: "https://example.test/private-cover.jpg" } }
                }
              }
            }
          }
        }),
        get: async () => {
          htmlRequests += 1;
          return { data: '<meta property="og:image" content="https://example.test/scraped-cover.jpg">' };
        }
      };
      const getUserInfoV2 = createGetUserInfoV2(defaultFuncs, {}, { userID: "42", jar: {} });
      const result = await getUserInfoV2("42");

      assert.strictEqual(result["42"].coverPhoto, null);
      assert.strictEqual(result["42"].coverPhotoStatus, "unavailable");
      assert.strictEqual(htmlRequests, 0);
    } finally {
      if (previousModule) require.cache[modulePath] = previousModule;
      else delete require.cache[modulePath];
      restoreClient();
      restoreLogger();
    }
  });
});

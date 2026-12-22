"use strict";

// Ported from Nexus-FCA (MIT, Copyright Nexus-FCA contributors) src/searchStickers.js
// Adapted to the fca-nx factory pattern (defaultFuncs, api, ctx).

const log = require("../../../func/logAdapter");
const { parseAndCheckLogin } = require("../../utils/client");

function formatSticker(res) {
  return {
    id: res.node.id,
    image: res.node.image,
    package: res.node.pack != null ? { name: res.node.pack.name, id: res.node.pack.id } : {},
    label: res.node.label
  };
}

// api.searchStickers(query, callback?) -> [{ id, image, package, label }]
module.exports = function (defaultFuncs, api, ctx) {
  return function searchStickers(query = "", callback) {
    let resolveFunc = function () { };
    let rejectFunc = function () { };
    const returnPromise = new Promise(function (resolve, reject) {
      resolveFunc = resolve;
      rejectFunc = reject;
    });

    if (typeof callback !== "function") {
      callback = function (err, data) {
        if (err) return rejectFunc(err);
        resolveFunc(data);
      };
    }

    const form = {
      fb_api_req_friendly_name: "StickersFlyoutTagSelectorQuery",
      variables: JSON.stringify({
        stickerWidth: 64,
        stickerHeight: 64,
        stickerInterface: "messages",
        query: String(query)
      }),
      doc_id: "4642836929159953"
    };

    defaultFuncs
      .post("https://www.facebook.com/api/graphql/", ctx.jar, form)
      .then(parseAndCheckLogin(ctx, defaultFuncs))
      .then(function (res) {
        const edges = res && res.data && res.data.sticker_search && res.data.sticker_search.sticker_results
          ? res.data.sticker_search.sticker_results.edges
          : null;
        if (!Array.isArray(edges)) throw new Error("searchStickers: unexpected response shape");
        callback(null, edges.map(formatSticker));
      })
      .catch(function (err) {
        log.error("searchStickers", err && err.message ? err.message : err);
        callback(err);
      });

    return returnPromise;
  };
};

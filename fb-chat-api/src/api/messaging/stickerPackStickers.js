"use strict";

// Ported from Nexus-FCA (MIT, Copyright Nexus-FCA contributors) src/stickerStore.js
// Adapted to the fca-nx factory pattern (defaultFuncs, api, ctx).

const log = require("../../../func/logAdapter");
const { parseAndCheckLogin } = require("../../utils/client");

// api.stickerPackStickers(packID, callback?) -> stickers in that pack
module.exports = function (defaultFuncs, api, ctx) {
  const FNAME = "stickerPackStickers";
  function wrap(fn) {
    return function (...args) {
      const hasCb = typeof args[args.length - 1] === "function";
      const callback = hasCb ? args[args.length - 1] : null;
      const params = hasCb ? args.slice(0, -1) : args;
      let resolveFunc = function () { };
      let rejectFunc = function () { };
      const p = new Promise(function (resolve, reject) { resolveFunc = resolve; rejectFunc = reject; });
      fn.apply(null, params).then(function (data) {
        if (hasCb) callback(null, data);
        resolveFunc(data);
      }).catch(function (err) {
        log.error(FNAME, err && err.message ? err.message : err);
        if (hasCb) callback(err);
        rejectFunc(err);
      });
      return p;
    };
  }


  async function makeRequest(form) {
    const resData = await defaultFuncs.post("https://www.facebook.com/api/graphql/", ctx.jar, form)
      .then(parseAndCheckLogin(ctx, defaultFuncs));
    if (!resData) throw new Error("GraphQL request returned no data.");
    if (resData.errors) throw resData.errors[0];
    return resData;
  }

  async function fetchPack(packID) {
    const res = await makeRequest({
      fb_api_caller_class: "RelayModern", fb_api_req_friendly_name: "CometStickerPickerPackContentRootQuery",
      variables: JSON.stringify({ packID: String(packID), stickerWidth: 128, stickerHeight: 128, scale: 3 }), doc_id: "23982341384707469"
    });
    const edges = res && res.data && res.data.sticker_pack && res.data.sticker_pack.stickers ? res.data.sticker_pack.stickers.edges : [];
    return (edges || []).map(function (e) {
      return e.node ? { type: "sticker", ID: e.node.id, url: e.node.image && e.node.image.uri, animatedUrl: e.node.animated_image && e.node.animated_image.uri, packID: e.node.pack && e.node.pack.id, label: e.node.label || e.node.accessibility_label, stickerID: e.node.id } : null;
    }).filter(Boolean);
  }

  return wrap(fetchPack);
};

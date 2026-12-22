"use strict";

// Ported from Nexus-FCA (MIT, Copyright Nexus-FCA contributors) src/stickerStore.js
// Adapted to the fca-nx factory pattern (defaultFuncs, api, ctx).

const log = require("../../../func/logAdapter");
const { parseAndCheckLogin } = require("../../utils/client");

// api.aiStickers(limit?, callback?) -> trending AI-generated stickers
module.exports = function (defaultFuncs, api, ctx) {
  const FNAME = "aiStickers";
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

  async function fetchAi(limit) {
    const res = await makeRequest({
      fb_api_caller_class: "RelayModern", fb_api_req_friendly_name: "CometStickerPickerStickerGeneratedCardQuery",
      variables: JSON.stringify({ limit: Number(limit) || 10 }), doc_id: "24151467751156443"
    });
    const nodes = res && res.data && res.data.xfb_trending_generated_ai_stickers ? res.data.xfb_trending_generated_ai_stickers.nodes : [];
    return (nodes || []).map(function (n) { return { type: "sticker", ID: n.id, url: n.url, label: n.label, stickerID: n.id }; });
  }

  return wrap(fetchAi);
};

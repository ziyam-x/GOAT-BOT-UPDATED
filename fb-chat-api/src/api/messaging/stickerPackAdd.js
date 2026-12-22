"use strict";

// Ported from Nexus-FCA (MIT, Copyright Nexus-FCA contributors) src/stickerStore.js
// Adapted to the fca-nx factory pattern (defaultFuncs, api, ctx).

const log = require("../../../func/logAdapter");
const { parseAndCheckLogin } = require("../../utils/client");

// api.stickerPackAdd(packID, callback?) -> adds a store pack to your account
module.exports = function (defaultFuncs, api, ctx) {
  const FNAME = "stickerPackAdd";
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

  async function addPack(packID) {
    const res = await makeRequest({
      fb_api_caller_class: "RelayModern", fb_api_req_friendly_name: "CometStickersStorePackMutationAddMutation",
      variables: JSON.stringify({ input: { pack_id: String(packID), actor_id: String(ctx.userID), client_mutation_id: String(Math.round(Math.random() * 10)) } }),
      doc_id: "9877489362345320"
    });
    return res.data.sticker_pack_add.sticker_pack;
  }

  return wrap(addPack);
};

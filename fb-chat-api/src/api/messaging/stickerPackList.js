"use strict";

// Ported from Nexus-FCA (MIT, Copyright Nexus-FCA contributors) src/stickerStore.js
// Adapted to the fca-nx factory pattern (defaultFuncs, api, ctx).

const log = require("../../../func/logAdapter");
const { parseAndCheckLogin } = require("../../utils/client");

// api.stickerPackList(callback?) -> merged list of your packs and store packs
function formatPackList(data) {
  const pl = data && data.data && data.data.picker_plugins && data.data.picker_plugins.sticker_picker && data.data.picker_plugins.sticker_picker.sticker_store && data.data.picker_plugins.sticker_picker.sticker_store.tray_packs ? data.data.picker_plugins.sticker_picker.sticker_store.tray_packs.edges : null;
  const viewer = data && data.data && data.data.viewer && data.data.viewer.sticker_store ? data.data.viewer.sticker_store : null;
  const packData = viewer && viewer.available_packs && viewer.available_packs.edges ? viewer.available_packs : (pl ? { edges: pl } : null);
  if (!packData || !packData.edges) return { packs: [], page_info: { has_next_page: false } };
  const packs = packData.edges.map(function (e) { return e.node ? { id: e.node.id, name: e.node.name, thumbnail: e.node.thumbnail_image && e.node.thumbnail_image.uri } : null; }).filter(Boolean);
  return { packs: packs, page_info: packData.page_info || { has_next_page: false }, store_id: viewer ? viewer.id : undefined };
}

module.exports = function (defaultFuncs, api, ctx) {
  const FNAME = "stickerPackList";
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

  async function fetchAll() {
    const mine = formatPackList(await makeRequest({
      fb_api_caller_class: "RelayModern", fb_api_req_friendly_name: "CometStickerPickerCardQuery",
      variables: JSON.stringify({ scale: 3, stickerInterface: "MESSAGES" }), doc_id: "10095807770482952"
    })).packs;
    let res = await makeRequest({
      fb_api_caller_class: "RelayModern", fb_api_req_friendly_name: "CometStickersStoreDialogQuery",
      variables: JSON.stringify({}), doc_id: "29237828849196584"
    });
    let parsed = formatPackList(res);
    const all = parsed.packs.slice();
    let pageInfo = parsed.page_info;
    while (pageInfo && pageInfo.has_next_page) {
      res = await makeRequest({
        fb_api_caller_class: "RelayModern", fb_api_req_friendly_name: "CometStickersStorePackListPaginationQuery",
        variables: JSON.stringify({ count: 20, cursor: pageInfo.end_cursor, id: parsed.store_id }), doc_id: "9898634630218439"
      });
      parsed = formatPackList(res);
      all.push.apply(all, parsed.packs);
      pageInfo = parsed.page_info;
    }
    const map = new Map();
    mine.concat(all).forEach(function (p) { map.set(p.id, p); });
    return Array.from(map.values());
  }

  return wrap(fetchAll);
};

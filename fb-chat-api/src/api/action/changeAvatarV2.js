"use strict";
/**
 * changeAvatarV2 - updated profile-picture flow:
 *   1. upload the image via /profile/picture/upload/
 *   2. set it with ProfileCometProfilePictureSetMutation
 * Usage: api.changeAvatarV2(imageURL | readableStream, caption, [callback])
 * The original api.changeAvatar is untouched.
 */

const utils = require("../../utils/nexusCompat");
const log = require("../../../func/logAdapter");

function toStream(source) {
  if (utils.isReadableStream(source)) return Promise.resolve(source);
  if (typeof source === "string" && /^https?:\/\//i.test(source)) {
    return require("axios")
      .get(source, { responseType: "stream", timeout: 30000 })
      .then(function (res) { return res.data; });
  }
  return Promise.reject(new Error("changeAvatarV2: image must be an http(s) URL or a readable stream"));
}

module.exports = function (defaultFuncs, api, ctx) {
  return function changeAvatarV2(link, caption, callback) {
    let resolveFunc;
    let rejectFunc;
    const returnPromise = new Promise(function (resolve, reject) {
      resolveFunc = resolve;
      rejectFunc = reject;
    });
    if (typeof caption === "function") {
      callback = caption;
      caption = "";
    }
    if (typeof callback !== "function") {
      callback = function (err, data) {
        if (err) return rejectFunc(err);
        resolveFunc(data);
      };
    }
    const userID = ctx.i_userID || ctx.userID;

    toStream(link)
      .then(function (stream) {
        return defaultFuncs.postFormData(
          "https://www.facebook.com/profile/picture/upload/?profile_id=" + userID + "&photo_source=57&av=" + userID,
          ctx.jar,
          { file: stream },
          {}
        );
      })
      .then(utils.parseAndCheckLogin(ctx, defaultFuncs))
      .then(function (up) {
        if (!up || up.error || up.errors || !up.payload || !up.payload.fbid) {
          throw (up && (up.error || up.errors)) || new Error("changeAvatarV2: upload did not return a photo id");
        }
        const form = {
          av: userID,
          fb_api_req_friendly_name: "ProfileCometProfilePictureSetMutation",
          fb_api_caller_class: "RelayModern",
          doc_id: "5066134240065849",
          variables: JSON.stringify({
            input: {
              caption: caption || "",
              existing_photo_id: up.payload.fbid,
              expiration_time: null,
              profile_id: userID,
              profile_pic_method: "EXISTING",
              profile_pic_source: "TIMELINE",
              scaled_crop_rect: { height: 1, width: 1, x: 0, y: 0 },
              skip_cropping: true,
              actor_id: userID,
              client_mutation_id: Math.round(Math.random() * 19).toString()
            },
            isPage: false,
            isProfile: true,
            scale: 3
          })
        };
        return defaultFuncs.post("https://www.facebook.com/api/graphql/", ctx.jar, form)
          .then(utils.parseAndCheckLogin(ctx, defaultFuncs));
      })
      .then(function (resData) {
        if (!resData || resData.error || resData.errors) throw resData || new Error("changeAvatarV2: empty response");
        callback(null, true);
      })
      .catch(function (err) {
        log.error("changeAvatarV2", err && err.message ? err.message : err);
        callback(err);
      });

    return returnPromise;
  };
};

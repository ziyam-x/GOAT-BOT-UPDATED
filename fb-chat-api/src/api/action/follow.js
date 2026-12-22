"use strict";

// fca-nx port by xalman. Original plugin by @YanMaglinte (fixed by Neth).
// Follow only: the reference's unfollow call reuses the follow doc_id, so it is
// not ported as working.

const { parseAndCheckLogin } = require("../../utils/client");

module.exports = function (defaultFuncs, api, ctx) {
  return function follow(userID, shouldFollow, callback) {
    const cb = typeof shouldFollow === "function" ? shouldFollow : callback;

    const promise = (async function () {
      if (shouldFollow === false) throw new Error("follow: unfollow is not supported (no verified doc_id)");
      if (!userID) throw new Error("follow: userID is required");
      const res = await defaultFuncs.post("https://www.facebook.com/api/graphql/", ctx.jar, {
        av: ctx.userID,
        fb_api_req_friendly_name: "CometUserFollowMutation",
        fb_api_caller_class: "RelayModern",
        doc_id: "25472099855769847",
        variables: JSON.stringify({
          input: {
            is_tracking_encrypted: true,
            subscribe_location: "PROFILE",
            subscribee_id: String(userID),
            tracking: null,
            actor_id: ctx.userID,
            client_mutation_id: "1"
          },
          scale: 1
        })
      }).then(parseAndCheckLogin(ctx, defaultFuncs));
      if (res && res.errors && res.errors.length) throw new Error(res.errors[0].message || "follow failed");
      return res;
    })();

    if (typeof cb !== "function") return promise;
    return promise.then((data) => cb(null, data), (err) => cb(err));
  };
};

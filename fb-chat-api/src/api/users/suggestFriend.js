"use strict";

// fca-nx port by xalman. Adapted from metachat (MIT) plugins/suggestFriend.js.

const { parseAndCheckLogin } = require("../../utils/client");

module.exports = function (defaultFuncs, api, ctx) {
  return function suggestFriend(count, cursor, callback) {
    if (typeof count === "function") { callback = count; count = 30; cursor = null; }
    if (typeof cursor === "function") { callback = cursor; cursor = null; }

    const promise = (async function () {
      const res = await defaultFuncs.post("https://www.facebook.com/api/graphql/", ctx.jar, {
        av: ctx.userID,
        fb_api_caller_class: "RelayModern",
        fb_api_req_friendly_name: "FriendingCometPYMKPanelPaginationQuery",
        doc_id: "9917809191634193",
        variables: JSON.stringify({ count: count || 30, cursor: cursor || null, location: "FRIENDS_HOME_MAIN", scale: 3 })
      }).then(parseAndCheckLogin(ctx, defaultFuncs));

      const data = res && res.data && res.data.viewer && res.data.viewer.people_you_may_know;
      if (!data) throw new Error("suggestFriend: unexpected response shape");
      return {
        suggestions: data.edges.map(({ node }) => ({
          id: node.id,
          name: node.name,
          url: node.url,
          friendshipStatus: node.friendship_status,
          profilePicture: node.profile_picture ? node.profile_picture.uri : null,
          mutualFriends: node.social_context ? node.social_context.text : "",
          topMutualFriends: node.social_context_top_mutual_friends || []
        })),
        hasNextPage: data.page_info.has_next_page,
        endCursor: data.page_info.end_cursor
      };
    })();

    if (typeof callback !== "function") return promise;
    return promise.then((data) => callback(null, data), (err) => callback(err));
  };
};

// Nexus-FCA: Advanced and Safe Facebook Chat API
// getAvatarUser.js - Get user avatar URLs

const utils = require("../../utils/nexusCompat");

module.exports = function (defaultFuncs, api, ctx) {
  function handleAvatar(userIDs, height, width) {
    let cb;
    const uploads = [];
    const rtPromise = new Promise(function (resolve, reject) {
      cb = (error, data) => data ? resolve(data) : reject(error);
    });

    userIDs.map(function (v) {
      const mainPromise = defaultFuncs
        .get(`https://graph.facebook.com/${v}/picture?height=${height}&width=${width}&redirect=false` + (ctx.access_token && ctx.access_token !== "NONE" ? "&access_token=" + ctx.access_token : ""), ctx.jar)
        .then(utils.parseAndCheckLogin(ctx, defaultFuncs))
        .then(function (res) {
          const url = res && res.data && res.data.url;
          if (!url) throw new Error("getAvatarUser: no avatar url returned for " + v);
          return { userID: v, url };
        })
        .catch(function (err) {
          return cb(err);
        });
      uploads.push(mainPromise);
    });

    Promise
      .all(uploads)
      .then(function (res) {
        return cb(null, res.reduce(function (Obj, { userID, url }) {
          Obj[userID] = url;
          return Obj;
        }, {}));
      })
      .catch(function (err) {
        return cb(err);
      });

    return rtPromise;
  }
  
  return function getAvatarUser(userIDs, size = [1500, 1500], callback) {
    let cb;
    const rtPromise = new Promise(function (resolve, reject) {
      cb = (err, res) => res ? resolve(res) : reject(err);
    });
    if (!Array.isArray(userIDs)) userIDs = [userIDs];
    handleAvatar(userIDs, size[0], size[1])
      .then(res => cb(null, res))
      .catch(cb);
    return rtPromise;
  };
};

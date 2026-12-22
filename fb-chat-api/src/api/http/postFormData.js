"use strict";

var log = require("../../../func/logAdapter");
const { getType } = require("../../utils/format");
const { parseAndCheckLogin } = require("../../utils/client");
module.exports = function(defaultFuncs, api, ctx) {
  return function postFormData(url, form, callback) {
    var resolveFunc = function() {};
    var rejectFunc = function() {};

    var returnPromise = new Promise(function(resolve, reject) {
      resolveFunc = resolve;
      rejectFunc = reject;
    });

    if (
      !callback &&
      (getType(form) == "Function" ||
        getType(form) == "AsyncFunction")
    ) {
      callback = form;
      form = {};
    }

    form = form || {};

    const userCallback = callback;
    let settled = false;
    const finish = function(err, data) {
      if (settled) return;
      settled = true;
      try {
        if (userCallback) userCallback(err, data);
      } catch (callbackError) {
        if (!err) err = callbackError;
      }
      if (err) rejectFunc(err);
      else resolveFunc(data);
    };
    // Preserve callback-only use without triggering an unhandled rejection when
    // legacy callers intentionally ignore the Promise returned by this method.
    returnPromise.catch(function() {});

    defaultFuncs
      .postFormData(url, ctx.jar, form, {})
      .then(parseAndCheckLogin(ctx, defaultFuncs))
      .then(function(resData) {
        finish(null, resData);
      })
      .catch(function(err) {
        log.error("postFormData", err);
        finish(err);
      });

    return returnPromise;
  };
};

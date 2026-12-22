"use strict";

const assert = require("assert");
const {
  SESSION_ENFORCEMENT_REQUIRED,
  isSessionEnforcement,
  isTransientTransportError,
  createSessionEnforcementError,
  isSessionEnforcementError
} = require("../src/utils/sessionStatus");

describe("session status classification", function () {
  it("recognizes checkpoint and account-restriction signals", function () {
    assert.strictEqual(isSessionEnforcement({ data: "Redirected to /checkpoint/601051028565049" }), true);
    assert.strictEqual(isSessionEnforcement({ errorSummary: "Your account is restricted" }), true);
    assert.strictEqual(isSessionEnforcement({ errorSummary: "Checkpoint verification required" }), true);
    assert.strictEqual(
      isSessionEnforcement({ response: { data: { error_summary: "Checkpoint verification required" } } }),
      true
    );
    assert.strictEqual(isSessionEnforcement({ message: "XCheckpointFBScrapingWarningController" }), true);
  });

  it("does not classify ordinary text about restrictions as an enforcement response", function () {
    assert.strictEqual(
      isSessionEnforcement({ data: "This help page discusses checkpoint and restricted accounts." }),
      false
    );
    assert.strictEqual(isSessionEnforcement({ message: "ordinary response" }), false);
    assert.strictEqual(isSessionEnforcement({ message: "Your account is restricted" }), false);
    assert.strictEqual(isSessionEnforcement({ data: "Checkpoint verification required" }), false);
  });

  it("keeps transport failures separate from enforcement", function () {
    const error = { code: "ECONNRESET", message: "socket hang up" };
    assert.strictEqual(isSessionEnforcement(error), false);
    assert.strictEqual(isTransientTransportError(error), true);
    assert.strictEqual(isTransientTransportError({ message: "checkpoint required" }), false);
  });

  it("creates a recognizable manual-review error without response data", function () {
    const error = createSessionEnforcementError();
    assert.strictEqual(error.code, SESSION_ENFORCEMENT_REQUIRED);
    assert.strictEqual(error.requiresManualAction, true);
    assert.strictEqual(isSessionEnforcementError(error), true);
    assert.strictEqual(error.message.includes("checkpoint"), false);
  });

  it("keeps send pacing fixed instead of adding human-like jitter", function () {
    const { setSendDelay } = require("../src/utils/sendThrottle");
    assert.deepStrictEqual(setSendDelay(3500, 9000), { delay: 3500, jitter: 0 });
  });
});

## [8.0.0] - Messenger feature ports (ported by xalman)

### Fixed (GoatBot compatibility)
- `sendMessage(msg, threadID, messageID)` replies to `messageID` again.
- `await sendMessage(..., callback)` now finishes, and a throwing callback no longer causes a second send.
- `unsendMessage(messageID, callback)` works; recent sends include their thread ID; a missing ack no longer hangs.
- `shareContact(..., messageID)` resolves.
- Added `api.searchUsers` (same as `getUserID`).
- `require("fca-nx/package.json")` is exported.

### Fixed
- Anger avatar effect: the wire name is now `AVATAR_ANGRY` (id 1001). `effect: "AVATAR_ANGER"` and `"AVATAR_ANGRY"` are both accepted. Not yet confirmed on a live account.

### Added
- Avatar effects without your own attachment upload and attach the matching GIF from `assets/avatar-effects/` on every send (you supply the four GIFs).
- Music sticker: `api.searchMusic`, `api.sendMusicSticker`, `api.stickers` (Lightspeed label 46, `send_type` 6).
- Message bump: `api.bumpMessage` (reply with `reply_type` 1, MQTT only).
- View-once: `api.OnceView` (detect, cache, show). Sending is unavailable without the native E2EE binary. Incoming events now keep view-once flags when the payload has them.
- Sticker search: `api.searchStickers` was already present and is unchanged.
- `api.follow` (follow only) and `api.suggestFriend`.

Adapted from metachat (MIT, rX).

## [8.0.0] - Avatar effects, E2EE removed

### Added
- Avatar message effects in `src/api/socket/sendMessage.js`. `effect: "AVATAR_LOVE" | "AVATAR_ANGER" | "AVATAR_LAUGH" | "AVATAR_CRY"` (or `1000`-`1003`, alias `AVATAR_ANGRY`) sends `send_type` 9, numeric `power_up_style`, and `metadata_dataclass.power_up.power_up_style` set to the style name. An attachment is kept as the character image. Bubble effects (`LOVE`, `GIFT_WRAP`, `CELEBRATION`, `FIRE`) are unchanged.

### Removed
- E2EE is fully removed: `src/api/socket/e2ee`, `listenE2EE`, the vendored engine, `third_party/FB-Messenger-E2EE`, and the login auto-connect. `api.listen` / `api.listenMqtt` are the MQTT listener. Sends no longer route through an E2EE bridge. Signal/protobuf dependencies that existed only for E2EE are dropped (`@signalapp/libsignal-client`, `@noble/curves`, `@noble/hashes`, `protobufjs`).

## [7.8.0] - E2EE inbox reliability + message effect payload

### Changed
- `sendMessage`: message effects now set `payload0.power_up_style = effectId` (previously `payload0.text_effect_id`). Effect names/IDs, `resolveEffect()` and the plain-text-only rule are unchanged.

### Docs
- `README.md`: replaced the outdated "Message effects removed (7.2.5)" note with the current `effect` usage, ID table and limits, and added an "E2EE inbox reliability" section.

### Fixed (E2EE inbox)
- E2EE auto-reconnect: the Noise WebSocket was retried only twice (5s, 10s) and then abandoned while `connected` stayed true, so the bot silently stopped receiving E2EE inbox messages. It now retries forever with capped backoff (5s, 10s, 20s, 40s, 60s), runs a single reconnect loop at a time, and ignores disconnects of non-E2EE sockets.
- E2EE send infinite loop: when the Noise socket was down, the vendor engine fell back to the fca adapter, which re-entered the E2EE bridge and looped forever. The cycle is now broken with a clear "E2EE socket dropped during send" error.
- E2EE send readiness: the bridge now checks the real socket state (not only the `connected` flag) and waits up to 20s for a reconnect before sending.
- E2EE text/attachment sends retry up to 3 times.
- Known E2EE threads no longer fall back to MQTT/HTTP when an E2EE send fails (that delivered the reply to the plain chat or lost it); the error is returned to the caller instead. Non-E2EE DMs keep the old cascade fallback.
- The bot now remembers E2EE threads in `.fca-nx/e2ee_threads.json`, so it can message an E2EE inbox proactively after a restart.
- `emoji` messages in E2EE inboxes are now sent as text.

### Known limits (unchanged)
- Sticker, location, mentions and `effect` are not supported on the E2EE path. Reactions, typing indicator and unsend still use the MQTT path.
- Not tested against a live Facebook account.

## [7.7.6] - Audio attachment LightSpeed send

- Added `api.sendAudio()` and `api.sendMusic()` as aliases for sending a local
  audio file, Buffer, or readable stream through the existing upload + LightSpeed
  MEDIA attachment path.
- This sends playable audio attachments; native Messenger music/XMA share cards
  remain unsupported because the reference archive does not contain a verified
  registration/request flow.

# Changelog

## 7.7.6

Built on 7.7.5. No existing 7.7.5 module was overwritten; five files were patched (listed below). Not tested against a live Facebook account: see "Verification".

### Added (ported from Nexus-fCA, adapted to this repo's request/session stack via `src/utils/nexusCompat.js`)
- Profile/account: `changeAvatarV2`, `changeName`, `changeUsername`, `getUID`, `getAvatarUser`, `searchFriends`, `sendFriendRequest`, `setActiveStatus`, `setProfileGuard`, `setProfileLock`, `getCtx`, `getOptions`, `getRegion`.
- Social/stories: `createPost`, `createCommentPost`, `sendComment`, `shareLink`, `note`, `setStoryReaction`, `setStorySeen`, `storyManager`.
- Messaging: `changeBlockedStatusMqtt`, `sendButtons`, `votePoll`, `generateAndSetTheme`, `getThreadTheme`, `stickerStore`.
- Sockets: `lsTask`, `getLsVersionId`, `listenRealtime`, `listenNotification`, `stopListenMqtt`.
- Already present in 7.7.5 and left untouched: `changeCover`, `changeNickname`, `createThemeAI`, `threadColors`, `postFormData`, `getCurrentUserID`.
- Session web context: `ctx.ttstamp`, `ctx.lsd`, `ctx.hsi`, `ctx.req_ID` (revision) are now parsed at login for the profile/story APIs. `ctx.jazoest` behaviour is unchanged.

### Fixed (in the ported code)
- `changeName` / `changeUsername`: custom headers were silently dropped by this repo's `post()` signature.
- `changeAvatarV2`: depended on a non-existent `api.httpPostFormData` and threw `new Error({...})` outside the promise chain; rewritten on `defaultFuncs.postFormData` with proper rejection.
- `getUID` / `getLsVersionId`: read `res.body`; this repo's HTTP layer exposes `res.data` / `res.status`.
- `getAvatarUser`: no longer sends `access_token=NONE`; rejects when no URL comes back.
- `shareLink`, `sendButtons`, `changeBlockedStatusMqtt`: used Nexus-only `ctx.callback_Task` / `reqCallbacks`; now go through `lsTask` (ack-routed, with timeout and cleanup) and return Promises. `sendButtons` `otid` is a string (was a lossy 53-bit number).
- `listenRealtime`: cookie header was built from `Cookie.toString()` (invalid); now uses `api.getCookies()`. `stop()` previously triggered the reconnect handler; now it cancels timers, closes the socket and never reconnects. Exponential backoff (3s..60s), single stream per session (a new call replaces the old one), 401/403 from the gateway stops with a "valid re-login required" error, frame length is a 16-bit big-endian field (was truncated above 255 bytes).
- `listenNotification`: duplicate `start()` reuses the running stream.
- `stopListenMqtt`: delegates to the existing `api.stopListening` graceful path (heartbeat, reconnect timers, pending tasks) and also stops the realtime stream; rejects with a clear error if nothing is connected.

### MQTT / session
- `/ls_resp` ack handling: `getTaskResponseData` now understands `unsend_message`, falls back to scanning `replaceOptimisticMessage` rows for first-time DMs, and treats generic tasks (block, poll, buttons, ...) as success on ack. A rejected/empty ack now reaches the caller as a descriptive error object instead of the string `"error"`.
- Realtime stream is torn down on full `stopListening` and on authentication loss (`emitAuth`), so it cannot keep reconnecting with a dead session.
- Audit result: automatic logout paths were already addressed in earlier releases (PINGRESP detection, no forced re-login on network errors, session-enforcement stop). Cookie-string/AppState parsing was probed with edge inputs (trailing `;`, quoted values, `=` inside values) and needed no change. No authentication check was bypassed.

### Not implemented (deliberately)
- **Music send / LightSpeed music send.** There is no verified send-side protocol: Nexus-fCA's own changelog (5.3.2 to 5.3.5) records live tests that failed and calls it a dead end. `api.sendMusic` stays the documented experimental wrapper. Shipping a guessed payload would be a placeholder, so none was added.
- Avatar effects (1000-1003) remain unverified; LOVE, GIFT_WRAP, CELEBRATION and FIRE are the verified effects.

### Verification
- `test/nexusPorts.test.js` (new, 52 tests): all 38 requested API names resolve to factories; ack extraction; `lsTask` publish/ack/reject/timeout/cleanup; block payload; realtime lifecycle against a local WebSocket server (cookie header, replacement, stop() without reconnect, notification dedupe, `stopListenMqtt`).
- All 109 API modules load and instantiate. The pre-existing suite gives identical results before and after (15 failures in this sandbox, all caused by uninstalled packages such as `bluebird`/`axios`/`duplexify`; run `npm install && npm test` to confirm).
- Network calls to Facebook (profile, post, story, poll, theme, sticker store, LightSpeed acks) have NOT been run against a live account.

## 7.6.9 — audit candidate (unpublished)

Built from the published 7.6.8 npm package plus the submitted source archive. This is a locally repaired source bundle; it has not been published to npm and has not been tested against a live Facebook account or endpoint.

### Fixed
- **E2EE ratchet integrity:** receive-side ratchet and skipped-key updates now commit only after AEAD authentication succeeds. A failed/tampered packet no longer consumes state needed to decrypt a valid retransmission.
- **E2EE frame parsing:** `decodeFrame()` validates every length prefix and rejects truncated or trailing data instead of returning partial frame contents.
- **E2EE reconnect lifecycle:** the `connect()` promise is cleared after either success or failure, allowing a fresh attempt after a disconnect or a failed attempt.
- **HTTP 404 diagnostics:** E2EE adapter and generic login-parser 404 messages/logs use a shared URL formatter. It omits credentials and query strings, masks long numeric path IDs, and emits `<invalid-url>` rather than echoing malformed input. The original request error still propagates.
- **E2EE loader diagnostics:** the expected vendor bundle path is derived from the module's real location.
- **HTTP callback/Promise contract:** `postFormData()` now settles its returned Promise when a callback is also supplied, while retaining callback-only compatibility and avoiding unhandled rejections for ignored callback-mode Promises.
- **Message send Promise contract:** callback-free sticker, emoji, URL, and attachment sends in `OldMessage` now return their completion Promise; callback-mode behavior is retained.
- **Delta resilience:** a malformed reply delta is skipped without discarding later valid deltas in the same payload.
- **HTTP retry policy:** resolved 429 responses are surfaced without automatic retry; idempotent 5xx responses can retry; non-idempotent 503 replay requires explicit `retryOn503: true`; multipart requests are never replayed, including pre-send network errors.

### MQTT
- Carries forward the **published 7.6.8** PUBACK flag sanitizer and its diagnostics. The submitted 7.6.7 ZIP did not include this change.
- Replacement now force-closes a prior MQTT client even if it has not completed connection setup, and clears its stale `t_ms` timeout before opening a new client.
- Synthetic integration coverage splits a malformed PUBACK across WebSocket messages, coalesces a second MQTT packet, and parses both through `mqtt-packet`. Unexpected error/disconnect events also exercise debounced recovery and replaced-client cleanup. These tests verify local wiring and scheduling, not current Facebook edge compatibility or the cause of observed disconnects.

### Tests added in this candidate
- Ratchet authentication-failure state rollback (current and skipped message keys).
- E2EE frame truncation/trailing-byte rejection, connect retry after failure/disconnect, and sanitized HTTP 404 diagnostics.
- MQTT sanitizer framing/normalization and `buildStream` integration with `mqtt-packet`.
- MQTT unexpected error/disconnect recovery, timer cleanup, and replacement of an in-progress client.
- HTTP 429/5xx, explicit 503 opt-in, multipart, and non-idempotent retry behavior.
- Callback/Promise completion for sticker, emoji, URL, and attachment sends in both callback and Promise styles; `postFormData` callback/Promise completion and delta continuation.

### Not claimed as fixed
- **E2EE HTTP 404:** its remote root cause remains undetermined. No live 404 response or authorized account trace was supplied, and no endpoint was changed.
- **Logout/session loss:** no current runtime logs or authorized account test were available. Source fixes cannot prevent actual server-side session expiration, account checkpoints, or restrictions.
- The standalone `ratchet.js` and `protocol.js` local tests do not exercise equivalent logic inside the unchanged bundled E2EE vendor engine. Active device-store behavior and current Facebook E2EE interoperability remain untested.
- GoatBot V2 itself was not installed or run. Compatibility evidence is limited to unchanged package exports and a CommonJS load smoke test; bot-specific commands/integration are not established.

### Validation and dependency notes
- The complete Mocha suite passes: **115 tests**. JavaScript `node --check` passes for all source/test `.js` files, and `npm ls --depth=0` reports a consistent declared dependency tree. Package and lockfile versions both read **7.6.9**.
- Against published 7.6.8, `index.js`, `index.d.ts`, `README.md`, package entry points, exports, dependencies, and engine range are unchanged. Source edits are confined to `postFormData.js`, `OldMessage.js`, `connectMqtt.js`, `parseDelta.js`, E2EE `index.js`/`protocol.js`/`ratchet.js`, login-parser 404 handling, request `methods.js`/`retry.js`, and the new `safeEndpointPath.js`; changelog, tests, and the reliability report are audit materials.
- The package-load smoke confirms the classic `require('fca-nx')` callable login and named exports. After building the sandbox's SQLite native binding, an in-memory `SELECT 1` query passed. No GoatBot V2 runtime was available.
- `npm run lint` cannot run because this source tree contains no ESLint configuration; the script is present in `package.json`, but invoking it exits with ESLint's “couldn't find a configuration file” error. No lint-clean claim is made.
- `npm audit --omit=dev` reports **7 production-tree findings (1 high, 6 moderate)**, including transitive `tar` advisories and the `cheerio`/selector dependency tree plus `sequelize`/`uuid`. Available suggested remediations include major-version changes; these were not applied blindly because they risk breaking compatibility. Review/upgrade those dependency chains in a separately tested release.

## 7.6.7 + reliability fixes (unreleased in the submitted archive)

Full analysis: `docs/RELIABILITY-REPORT.md`.

### Fixed
- Cookie import no longer drops cookies that live longer than a year (e.g. 400-day `datr`).
- MQTT reconnect uses exponential backoff, then a 5-minute cooldown; a short network outage no longer triggers a credential login.
- `getSeqID` credential re-login can no longer loop; all credential logins share one limiter (default 2/hour).
- Retried POSTs keep their body; 5xx retries no longer multiply requests; POSTs are not replayed when that could duplicate an action; HTTP 429 is never auto-retried and exposes `Retry-After`.
- A stale `t_ms` timer no longer tears down a healthy connection.
- `enableAutoSaveAppState` actually saves; appstate writes are atomic and mode 0600.
- Backup restore is scoped to the current account; no shared fallback cookie jar.
- Cookie strings containing `=` in a value are parsed correctly.
- `performAutoLogin` honours `config.autoLogin`.

### Added
- `api.getSessionDiagnostics()` (no secrets in output).
- Error classification (`err.category`, `err.retryable`) and a `rateLimit` event.
- Secret redaction in both loggers; `safeError()` for raw error printing.
- `config.maxCredentialLoginsPerHour`; MQTT options `reconnectCooldownMs`, `maxReconnectAttempts`.
- 70 regression tests (`test/*.test.js`).

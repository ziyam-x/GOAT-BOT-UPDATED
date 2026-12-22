# FCA-NX 7.6.7 - Reliability and Session-Safety Report

Prepared for: XALMAN (FCA-NX / GOAT BOT). Date: 2026-12-08.

## 1. Read this first: what this work can and cannot do

FCA-NX logs in to a personal Facebook account with cookies and drives Messenger through private, undocumented web endpoints and an MQTT-over-WebSocket channel. Meta's published policy does not permit that.

- Meta's *Automated Data Collection Terms* say that, without Meta's prior written permission, automated means of accessing or collecting data from its Products are prohibited, and that Platform APIs are the allowed route. The page says this applies even when the automation is logged in to an account.
- The *Messenger Platform* is the sanctioned programmatic channel. It is for Facebook Pages (and Instagram professional accounts), not for personal accounts.

So the account can be checkpointed, restricted or disabled at any time regardless of code quality, and no engineering removes that risk. What engineering can do is stop the library from causing *self-inflicted* trouble: needless credential logins, request storms, lost cookies, leaked secrets. That is what was done here.

**Not done, on purpose:** I did not add or extend anything meant to hide automation from Meta's detection (fingerprint rotation, header randomisation, traffic shaping to look human). The existing client-identity code was left as it was.

## 2. Official sources consulted

| Topic | Source | Takeaway |
|---|---|---|
| Automated access | developers.facebook.com/docs/development/terms-and-policies/automated-data-collection/ | Prior written permission required for automated collection; Platform APIs are the allowed means. |
| Messenger policy | developers.facebook.com/documentation/business-messaging/messenger-platform/policy.md | Messenger Platform is for Pages / business messaging; 24-hour standard messaging window. |
| Rate limits | developers.facebook.com/docs/messenger-platform/overview/rate-limiting | Limits apply to the Page Send API; no throttle error codes were listed on that page. |

Gaps, stated honestly: (a) my attempt to read Meta's Messenger error-code reference failed because my tool quota ran out, so no Graph error-code mapping is claimed; (b) my GitHub searches returned repository landing pages and two old `facebook-chat-api` issues (#862 "Is this api dead?", #867 "wrong username/password error"), which I did not read in depth. Nothing in this report depends on community issue threads. Every root cause below was found in your source and, where possible, reproduced by a test.

## 3. Official Messenger Platform vs. unofficial library

| | Official Messenger Platform | FCA-NX (unofficial) |
|---|---|---|
| Identity | A Facebook Page | A personal account's cookies |
| Policy status | Sanctioned | Outside Meta's terms |
| Auth | Page access token (revocable, scoped) | Session cookies (`c_user`, `xs`) = full account access |
| Stability | Versioned, documented, deprecation notices | Private endpoints; can break or be blocked without notice |
| Reach | Users who messaged the Page (24 h window, tags) | Anyone the account can message |
| Rate limits | Documented | Undocumented; enforced by detection |
| Risk to a personal account | None | Checkpoint, restriction or ban |

If the bot's job is customer-style messaging, migrating to a Page + Messenger Platform webhook is the durable answer. If it needs to act inside personal chats and groups, there is no official equivalent.

## 4. Root causes found in 7.6.7 (all fixed)

Severity is my judgement of how likely the issue is to produce checkpoints, logouts or lost sessions.

| # | Severity | Problem | Fix |
|---|---|---|---|
| R1 | High | **Cookie import dropped long-lived cookies.** `setJarCookies` guessed seconds vs. milliseconds with "seconds if < now + 1 year". Browsers cap cookie life at 400 days, so cookies such as `datr` were read as milliseconds, landed in January 1970 and were discarded. A session missing `datr` no longer looks like a known browser, a plausible trigger for suspicious-login warnings. | New `cookieExpiry.js`: values below 1e11 are seconds, otherwise milliseconds; ISO strings and Dates handled; already-expired cookies are skipped and logged by name only. |
| R2 | High | **A 15-second network blip caused a password login.** MQTT reconnect used a fixed 5 s gap and, after 3 tries, forced a credential login. The exponential-backoff function existed but was never called. | New `reconnectPolicy.js`: exponential backoff with jitter, then a 5-minute cooldown that first checks the cookie session with one request. A credential login happens only if that check proves the session invalid. |
| R3 | High | **Unbounded credential-login loop in `getSeqID`.** After a "successful" re-login it called itself with the retry counter reset to 0; if the session was still bad it logged in again, forever. This path bypassed every limit. | One shared limiter for all credential-login paths: 2 per hour by default (`config.maxCredentialLoginsPerHour`). |
| R4 | High | **Retry layer replayed requests wrongly.** (a) A retried POST re-sent an *empty body* (the already-serialised string was dropped by the encoder), which Facebook answers with a login redirect that the library misreads as an expired session. (b) A persistent 5xx caused **31** HTTP-layer calls for one request (nested retries); now 5. (c) POSTs were replayed after 500/502/504 or ECONNRESET, which can send a message twice. (d) HTTP 429 was not handled at all. | New `formBody.js` and `retryPolicy.js`. 429 is never retried and surfaces `Retry-After` plus a `rateLimit` event. POSTs are replayed only on 503 or on errors that happen before the request leaves the machine. Multipart uploads are never replayed. |
| R5 | Medium | **Stale `t_ms` timer tore down a healthy connection.** The 15 s timer from a replaced connection fired later and forced a reconnect cycle. | Timer is cancelled on close and ignored if its client is no longer current. |
| R6 | Medium | **`enableAutoSaveAppState` never saved.** It tested `appState.appState.length`, but `getAppState()` returns a plain array, so every save was skipped. The write was also non-atomic and world-readable. | Shared `appStateStore.js`: validated, atomic (temp file + rename), mode 0600, `.bak` of the last good state, truncation guard. `sessionGuard` uses the same store. |
| R7 | Medium (multi-account) | **Cross-account cookie mixing.** Backup restore with no account id loaded the newest backup of *any* account, and a `null` jar fell back to a process-wide shared jar. | Restore is scoped to the account being logged in; the per-session jar is used; a warning is logged when scoping is impossible. |
| R8 | Medium | **Secrets could reach logs.** Printing an axios-style error with `console.error(err)` prints the request's `Cookie:` header (verified by experiment). | `redact.js` and `safeError()`: both loggers redact; raw-error print sites changed. |
| R9 | Low | Cookie strings were split on every `=`, truncating values containing `=`. | Split on the first `=` only. |
| R10 | Low | `performAutoLogin` ignored `config.autoLogin`; the 24 h `fb_dtsg` timer was never `unref`'d; the caller's appstate array was mutated. | Fixed. |

## 5. New diagnostics

`api.getSessionDiagnostics()` returns a snapshot that is safe to paste into a bug report: cookie presence flags and expiry times (never values), connection state, reconnect counters, credential-login usage in the last hour, and the last classified error. The account id appears only as its last four digits.

Errors are now classified (`verification_required`, `login_blocked`, `auth_expired`, `rate_limited`, `network`, `server`, `client`, `parse`) and exposed as `err.category` / `err.retryable`.

## 6. Recommendations

1. **One process per account, one cookie set per process.** Running the same cookies in two places creates competing sessions.
2. **Keep the IP and region stable.** Moving a long-lived session between datacentres is a classic new-login signal.
3. **Treat a credential login as an incident, not a retry.** When the session dies, refresh the appstate from a real browser session you control. Keep `autoLogin` off unless you accept the risk.
4. **Protect appstate files.** They are equivalent to a logged-in session: mode 0600, never in git, never in logs or screenshots.
5. **Do not enable the `apiServer` login method.** It sends your email, password and 2FA seed to a third-party server. If you need it, self-host it.
6. **Watch `getSessionDiagnostics()`.** Alert on `manualActionRequired`, `credentialLoginsLastHour > 0`, and rising `reconnectAttempts`.
7. **Back off on `rateLimit` events.** Slow the bot's own send rate instead of retrying.
8. **Consider the official Platform** where a Page-based design fits (Section 3).

## 7. Test results

- Full suite: **80 passing, 0 failing** (10 existing + 70 new), run on Node v22.23.5; the project declares `node >= 18`.
- The new regression tests were run against the **unfixed** 7.6.7 code to confirm they detect the bugs: 7 of 12 HTTP-layer tests failed there, and 8 of 9 MQTT lifecycle tests failed there. The tests that check preserved behaviour pass on both versions.
- Measured: one persistently failing request caused 31 HTTP-layer calls in 7.6.7 and 5 now.

**Limits of the testing:**
- No live Facebook session was available, so nothing was tested against Facebook itself.
- Package installs were blocked in my environment, so `mocha`, `axios`, `mqtt`, `tough-cookie` and the others could not be installed. I ran the tests with a small mocha-compatible runner, and modules that need those packages were stubbed. **Please run `npm install && npm test` on your machine.**
- `module/loginHelper.js` cannot load without those packages, so the cookie-import change there was checked by reading and by testing the extracted logic (`cookieExpiry.js`), not by running the file end to end.

## 8. Known limitations and things I deliberately did not change

- The bot can still be checkpointed or restricted; see Section 1.
- Private endpoints, hard-coded MQTT app ids and the browser-identity strings are unchanged and can break whenever Meta changes them.
- `src/api/socket/e2ee/vendor/fb-e2ee.cjs` is a 343 KB vendored bundle that I did not audit.
- `src/remote/remoteClient.js` connects to a server you configure. It sends account/region/version info, not credentials, but review it before enabling.
- The session-activation fallback in the login flow can still issue a few extra GETs at startup; I left it as it was.
- After the slow cooldown phase, reconnect attempts continue every ~5 minutes indefinitely (by design: no permanent give-up), unless the session is proven invalid or a checkpoint is detected.

## 9. Files changed

Modified: `module/loginHelper.js`, `module/login.js`, `func/logger.js`, `index.d.ts`, `src/utils/logger.js`, `src/utils/loginParser/parseAndCheckLogin.js`, `src/utils/request/methods.js`, `src/utils/request/retry.js`, `src/api/socket/core/connectMqtt.js`, `src/api/socket/core/getSeqID.js`, `src/api/messaging/sessionGuard.js`, `src/api/action/enableAutoSaveAppState.js`, `src/api/action/refreshFb_dtsg.js`, `src/api/http/httpGet.js`, `src/api/http/httpPost.js`.

New modules: `src/utils/cookieExpiry.js`, `appStateStore.js`, `redact.js`, `errorClassifier.js`, `src/utils/request/retryPolicy.js`, `formBody.js`, `src/api/socket/core/reconnectPolicy.js`, `src/api/action/getSessionDiagnostics.js`.

New tests: `test/persistence`, `requestPolicy`, `redact`, `reconnectPolicy`, `httpLayer`, `mqttReconnect`, `persistenceIntegration` (all `*.test.js`).

New settings: `config.maxCredentialLoginsPerHour` (default 2); MQTT options `reconnectCooldownMs` (default 5 min) and `maxReconnectAttempts` (fast-phase length).

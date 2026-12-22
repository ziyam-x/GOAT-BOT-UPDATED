# FCA-NX 7.6.9 candidate: final verification

## Release status

This is an **unpublished audit candidate**, not a stable or npm-published release. The full local Mocha suite passed, and the candidate ZIP is prepared for controlled testing. No live Facebook account, endpoint, or authorized GoatBot V2 runtime was used.

## Test and validation results

| Check | Result | What it establishes |
|---|---|---|
| `npm test` | **PASS — 115 passing, 0 failing** | All included Mocha regression and unit tests pass on the final candidate source. |
| JavaScript syntax (`node --check` for every project `.js`, excluding `node_modules`) | **PASS** | All project JavaScript files parse under the test runtime. |
| `npm ls --depth=0` | **PASS** | Declared top-level dependencies are present and npm reports a consistent installed tree. |
| CommonJS package-load and SQLite smoke | **PASS** | `require('./')` remains a callable login function with the expected named exports. After building the native dependency, an in-memory SQLite query also passed. |
| `npm run lint` | **NOT RUNNABLE** | ESLint exits because the source tree has no ESLint configuration. No lint-clean claim is made. |
| `npm audit --omit=dev` | **FAIL / findings present** | npm reports 7 production-tree findings: 1 high and 6 moderate. See dependency notes below. |
| Live Facebook MQTT/E2EE or GoatBot V2 integration | **NOT RUN** | Requires a user-authorized service account and runtime environment. |

The package and lockfile root versions both read `7.6.9`.

## Fix-by-fix verification

### MQTT sanitizer and recovery

The 7.6.8 PUBACK sanitizer is present in the actual MQTT WebSocket stream construction. The regression test routes a malformed PUBACK through `buildStream`, splits it across WebSocket messages, coalesces a second packet, and parses both normalized packets with `mqtt-packet`. Chunk-boundary, unchanged-valid-frame, and fail-open framing tests pass.

Reconnect tests exercise synthetic `close`, `error`, and `disconnect` events. They verify a single debounced reconnect, exponential retry/cooldown policy, session checks, no forced credential login for transient network failures, and stale timer cleanup. Replacing a connection now force-closes an old client even when it had not completed connection setup.

These are local stream and lifecycle tests. They do not prove Facebook currently sends the same PUBACK bytes or identify the cause of a live disconnect. The WebSocket edge, Facebook MQTT credentials, server-side reconnect behavior, and downstream backpressure under sustained traffic were not tested against a live service.

### E2EE state, frames, lifecycle, and 404 diagnostics

Local ratchet tests verify a tampered current-chain packet and a tampered skipped-key packet do not advance receive state; the original valid packets remain decryptable. Frame tests cover round-trip, truncation, truncated prefixes, and trailing bytes. Connect tests cover a fresh connection after explicit disconnect and a retry after a rejected connect promise.

Synthetic HTTP tests exercise the E2EE adapter's 404 logger and verify the original error propagates while credentials and query strings are omitted. The shared endpoint formatter emits `<invalid-url>` rather than echoing malformed input. A generic login-parser 404 test verifies its error and logger are sanitized too.

The endpoint causing the user's live E2EE 404 remains unknown. No remote endpoint was changed. The local ratchet and frame helpers are separate from the bundled `vendor/fb-e2ee.cjs` implementation; the vendor bundle is unchanged from 7.6.8, so tests here do not establish its internal ratchet, parser, device-store, handshake, or current Facebook interoperability behavior. The bridge's socket-level reconnect timers were not exercised with a live vendor engine.

### Callback and Promise compatibility

Tests cover callback-free Promise completion for `OldMessage` sticker, emoji, URL, and attachment sends. Callback completion is tested for all four payload types. `postFormData` tests cover Promise and callback settlement on success and failure plus the callback-as-second-argument overload.

The root CommonJS entry remains the callable login export, and `login`, `default`, and named exports are smoke-checked. The URL-in-message-body delegation path remains governed by `sendMessage`; no GoatBot-specific command execution test was available.

### HTTP retry behavior

Tests verify resolved 429 is surfaced once with a rate-limit event, idempotent 5xx responses retry, non-idempotent 500/5xx are not replayed, and a non-idempotent 503 retry requires explicit `retryOn503: true` in the low-level retry utility. Multipart operations are marked non-replayable and tested against resolved 503 and pre-send network failures. The login parser separately tests its established 503 retry policy and multipart suppression.

## Comparison with published 7.6.8

Compared against the extracted published npm package, `index.js`, `index.d.ts`, and `README.md` are byte-identical. `main`, `types`, root exports, declared dependencies, and Node engine range are unchanged. There are no source-file deletions in `src/`, `module/`, or `func/`.

Candidate source edits are limited to the E2EE HTTP/ratchet/frame code, MQTT reconnect cleanup, malformed-delta handling, callback/Promise behavior, HTTP retry handling, generic 404 sanitization, and the shared URL sanitizer. Package version changes from `7.6.8` to `7.6.9`. The tests, changelog, reliability report, and lockfile are release/audit materials, not runtime API changes.

## Remaining known issues

- **Live MQTT cause is not established.** The sanitizer fixes a local packet-acceptance path; it cannot verify why a particular production connection drops.
- **Live E2EE 404 cause is not established.** The runtime message now gives a sanitized status/path when the request provides one. The path was not obtained from the user's live error, so retired endpoint versus incompatible request versus other cause is unresolved.
- **Bundled E2EE internals are not covered by the standalone ratchet/frame tests.** The vendor bundle was not modified or independently audited line by line in this final verification.
- **Logout/session loss is not claimed fixed.** Server-side session expiry, checkpointing, and account restrictions remain outside local unit-test proof.
- **GoatBot V2 was not run.** Public entry-point continuity is checked, but there is no GoatBot installation/configuration in this environment.
- **ESLint has no project configuration.** The existing lint script fails before linting any file.
- **Dependency audit findings remain.** `npm audit --omit=dev` identifies transitive `tar` advisories and findings through `cheerio`/selector packages and `sequelize`/`uuid`. npm's suggested fixes include major-version changes; these were not applied without compatibility tests.
- **The sandbox dependency install initially skipped native build scripts.** `sqlite3` was subsequently rebuilt from source, and a separate in-memory `SELECT 1` operation passed. The release ZIP excludes `node_modules`; users must run `npm install` in their environment.
- **Sanitized paths are diagnostic, not secret-proof.** URL credentials and query strings are removed, and long numeric path runs are masked. Other opaque/non-numeric identifiers in a valid URL path can still appear.

## Install and test the candidate

1. Download `fca-nx-7.6.9-audited-source.zip` and extract it to a new directory. Do not overwrite the currently running bot installation yet.
2. From the extracted project directory, install dependencies and run the local suite:

   ```sh
   npm install
   npm test
   ```

3. Run JavaScript syntax checks if desired:

   ```sh
   find . -path './node_modules' -prune -o -type f -name '*.js' -print0 \
     | xargs -0 -r -n1 node --check
   ```

4. In a separate GoatBot V2 test copy, install this extracted directory without publishing it:

   ```sh
   cd /path/to/your/GoatBot-V2
   npm install --no-save /absolute/path/to/extracted-fca-nx-7.6.9
   npm ls fca-nx
   ```

5. Start the bot only with an account and session you are authorized to use. Keep a backup of its existing appstate, and first check login, message events, callback-style send commands, Promise-style sends, MQTT reconnect behavior, and any E2EE operation that previously returned 404. Save sanitized logs containing the E2EE status/path and MQTT diagnostics. Do not share cookies, appstate, passwords, tokens, or full URLs containing query strings.

To revert a local GoatBot test, restore its prior package lock and install the prior dependency state. This candidate has not been published, and no `npm publish` command has been run.

# Testing

## Commands

    npm test
    node --test test/task-extractor.test.js
    node --test --test-name-pattern "rules provider" test/task-extractor.test.js
    node test/eval-extract --provider rules
    node test/eval-extract --provider rules --reference-date 2026-10-22 --details

The test script is node --test. The evaluator defaults its reference date to 2026-10-22 and
compares fixture expectations for deadline, priority, and task.

## Test layout

| File | Coverage |
|---|---|
| test/env-names.test.js | New-name precedence, one names-only legacy warning, bot isolation and legacy-consumer scan |
| test/server-config.test.js | VM startup guards, shared SeaTalk base URL and independent bot credentials/ranges |
| test/feedback-config.test.js | Disabled/incomplete feedback settings and non-loopback signing-secret guard |
| test/feedback-extractor.test.js, fixtures/feedback-cases.json | All categories/types, mention stripping, empty content, references and fake provider fallback |
| test/feedback-card.test.js | Suggested type marks, button-free completion and isolated callback grammar |
| test/feedback-duplicates.test.js | Exact/normalized/containment/Jaccard matches, threshold, Type gate, invalid rows, ranking and cap |
| test/feedback-sheets.test.js | A:J rows, single-read duplicate hints, concurrent detection, formula protection, fixed defaults, Vietnam date boundary, queued max(No)+1 and failure recovery |
| test/server-feedback.test.js | Actual webhook/HTTP handler functions in VM with fakes: per-bot signatures, dedupe, 503, sender checks, type redraw, repeated confirms, gates, dry run, thread filtering and redraw failures |
| test/dashboard-feedback.test.js | DOM fakes: owner/viewer actions, tab routing/storage/keyboard, filtering, escaping, per-tab status and bot-tagged SSE |
| test/task-extractor.test.js | JSON parsing, prompt, deterministic and mocked LLM extraction, deadlines, priorities, revisions, card builders, SeaTalk calls and auth |
| test/google-service-account.test.js | Generated-key JWT signature/claims, token cache and concurrent refresh, invalid key handling |
| test/google-sheets.test.js | Service-account status, Sheet access cache, and 403/404 error mapping |
| test/allowlist.test.js | Missing/invalid files, mtime reloads, email normalization, and role precedence |
| test/session.test.js | HMAC cookies, tampering/expiry, renewal threshold, flags, and secret persistence |
| test/github-server.test.js | Isolated HTTP server with fake SeaTalk: dedicated GitHub app/token for test alerts and signed PR webhooks, and no Tasks credential fallback |
| test/github-poller.test.js | Injected fetch/clock/timers: baseline, opens/updates/force pushes, close/reopen, ETag/pagination, retries/shared dedupe, rates/401, sequential scheduling, restart state, unreadable files, registration/seeds and token redaction |
| test/github-watch.test.js | GitHub HMAC, repo names, alerting actions, card text, delivery/alert dedupe, rejections, unregistered repos, unconfigured/failed sends and retry, registry persistence and route roles |
| test/access-control.test.js | Public/viewer/owner route matrix, HTML redirects, unknown routes, loopback and same-origin policy |
| test/google-login.test.js | Signed OAuth state, restart/expiry, cookie binding, error codes and safe logs, host redirect, login-page behavior, verified email, allowlist, and session issuance |
| test/task-acknowledgement.test.js | PIC-only acknowledgement, Sheet re-read/write, UpdatedAt, idempotence, final statuses, and card update |
| test/task-reminder.test.js | Command variants/negatives/cap, Vietnam deadline math, per-task DM routing, skip/failure isolation and integration gates |
| test/seatalk-reminder.test.js | Exact reminder/DONE cards, additive callback parsing, documented contacts response, positive email cache, employee statuses/ambiguity and API code 103 |
| test/task-done.test.js | PIC-only status CAS, UpdatedAt, already DONE, gates, missing row, CAS miss, three concurrent clicks, fallback DM and retry |
| test/server-reminder.test.js | Isolated server orchestration: reminder interception, skipSheet dry run, thread filter, old routes and DONE webhook dispatch |
| test/deploy-package.test.js | Offline Windows ZIP packaging with fake configuration, complete integration inputs, path remapping, provider selection, blocked unsafe/missing inputs and environment-example inventory |
| test/prepare-device.test.js | Fresh-device setup, consolidated missing inputs, explicit key import, generated session secret and non-overwrite/idempotence of restored configuration |
| test/sheet-task-updates.test.js | Update-intent/status parsing, A:I row conversion and Creator preservation, Sheet client lookup, update cards, PIC/Creator authorization and PIC notification routing |
| test/thread-sessions.test.js | Session/task routing, quoted messages, clarification choices, five-task limit, short IDs, reopening |
| test/fixtures/extraction-cases.json | 75 input messages with deadline, priority, and task expectations |
| test/eval-extract | CLI evaluator for fixture exact-match rates |

There is no direct test import of server.js: importing it loads local configuration and starts
listening. Reminder tests evaluate selected functions in a VM; feedback integration tests evaluate
the actual HTTP handler, webhook, signature, normalization and state functions in a VM with fake
clients and request/response objects. These tests do not read workspace credentials, open a TCP
listener, or call external services. They cover authorization dispatch, bot isolation and feedback
lifecycle, but not full startup, real socket/SSE lifecycle or deployed SeaTalk/Google behavior.
GitHub HTTP tests additionally start an isolated child server and local fake SeaTalk API on
loopback sockets, with fixture credentials only. They verify startup and dedicated GitHub
app/token wiring through the test-alert and signed webhook routes, including no Tasks fallback.
Real OAuth, SSE lifecycle and deployed integrations still need separate verification.
Dashboard tests use DOM/EventSource/fetch fakes; browser layout remains a manual verification.
Contacts tests fake documented responses and cannot verify deployed app permissions or Service
Scope. Live diagnosis requires separate authorization.

## Fakes and fixture workflow

- task-extractor.test.js replaces globalThis.fetch for Chatflow/Compass calls and restores it
  in finally. SeaTalkClient accepts a fetchImpl constructor option for outbound call tests.
- Google service-account tests generate throwaway RSA keys and fake the token endpoint. Sheets
  tests inject token providers or replace readValues; no live Google account is used.
- Google login tests fake both Google endpoints and use in-memory allowlist/session dependencies.
- Auth tests use in-memory file adapters and deterministic session secrets; they do not open `.auth/`.
- A fixture has message, deadline, priority, and task fields. Use the evaluator's pinned
  reference date for relative dates, or pass --reference-date explicitly.
- Include focused unit tests for edge cases in addition to a fixture when changing parser
  behavior. Fixtures alone do not test PIC/status/auth or the server route.
- Check exact field mismatch output with --details; do not use an external LLM for the rules
  baseline.

## Change checklist

| If you change… | Also update / run… |
|---|---|
| Deadline language or calendar rules | rules/DEADLINE_POLICY.md, task-extractor.js, prompt examples, fixtures, deadline tests, rules eval |
| Priority precedence or defaults | rules/TASK_PRIORITY_POLICY.md, deterministic code, conflicting-priority tests and fixtures, rules eval |
| PIC or mention interpretation | rules/PIC_POLICY.md, payload-hint tests, task-extractor.js |
| Card callback values | confirmation-routing.js, seatalk.js, parser/card tests; preserve existing callback compatibility |
| Authorization | confirmation-auth.js plus allowlist/session/access-control/login suites; inspect server call sites |
| Sheet columns, row IDs, or service-account auth | google-sheets.js, google-service-account.js, integrations docs, and client tests; treat contract changes as breaking |
| HTTP/SSE flow | server.js and public/app.js; use server-feedback.test.js VM route tests and dashboard-feedback.test.js; github-server.test.js covers isolated startup/HTTP for GitHub; SSE lifecycle remains untested |
| Google login | google-login.test.js covers signed state across instances, error codes and safe logs, account choice, host matching, and login-page messages; HTTP route wiring still needs a local smoke check |
| Environment names/defaults | .env.example, server.js reads, integrations docs; treat runtime-changing changes as breaking |

## Local HTTP smoke check

Run the server on loopback with `TASK_EXTRACTOR=rules`, a temporary allowlist file outside the
repository, `AUTH_SESSION_SECRET` set for the smoke process, and no Google credentials. Verify
that `GET /` redirects to `/login`, `GET /api/messages` returns 401, `GET /healthz` returns
`{ "ok": true }`, a SeaTalk `event_verification` POST returns 200, `/login` returns 200, and
`GET /auth/google` returns 404. Stop the server after the checks; do not perform Google login.


Feedback fixture coverage runs with `node --test test/feedback-extractor.test.js` as part of
`npm test`; no separate feedback evaluator CLI is added. Task extraction regression coverage
still requires `npm run eval:extract -- --provider rules` after policy/extraction changes.
Packaging/device tests use temporary fake configuration only, including the optional feedback
credential group and shared provider retention. They never package the developer's credentials.

Tasks configuration uses `TASKS_SEATALK_*` / `TASKS_GOOGLE_SHEETS_*`; `TASK_EXTRACTOR` stays unchanged. Feedback uses its own `FEEDBACK_*` credentials, optional `FEEDBACK_SEATALK_ACCESS_TOKEN`, and `FEEDBACK_GOOGLE_SHEETS_RANGE` (default `A:J`). Legacy Tasks names remain accepted only through `src/env-names.js` with one names-only warning; new names take precedence and ZIPs emit only new names. Shared provider, service-account, OAuth/auth and `SEATALK_API_BASE_URL` settings remain unprefixed. See `docs/integrations-and-config.md` for the migration table.

No-PIC routing: `src/message-intent.js` owns pure classification, filters and list formatting;
`src/no-pic-flow.js` owns bounded menus and injected read-only delivery.
`test/message-intent.test.js` covers classification/filter/calendar tables;
`test/server-intent.test.js` runs actual server orchestration/webhook functions with offline
SeaTalk/Sheets fakes, menu identity/expiry/cap, list read path, mention gate and unchanged routes.

Deadline regressions include 26 period expressions across normalizeDeadline, provider raw-value
fallback and rules extraction, plus explicit-label precedence, leap years, calendar rollovers,
a Vietnam midnight transition in a long-lived extractor, and fake-provider prompt anchors.
The rules evaluator includes 75 fixtures; no live LLM or external service was called.

DONE regression tests cover one-time Creator delivery, self email/code, empty/unresolved Creator,
DM failure isolation, authorization, write failure, missing row, paused writes and CAS misses.

Intent tests include giving/receiving direction tables, verified giving mentions, combined filters
and case-insensitive exact Creator matching. Server intent tests verify sender-only Creator rows
and the missing-sender guard for both Creator and PIC without additional Sheet reads.

Self-reference regressions include 24 positive and 16 negative phrases, helper/PIC and
list/link/update precedence, explicit mention/email/label precedence, and two new rules
fixtures for the reported sentence and its unaccented form. `server-intent.test.js` also
runs the actual draft extraction, PIC-code resolution and confirmation-card functions
with rules-only extraction and fake delivery, verifying today's Vietnam deadline and
sender PIC while unclear/help messages still produce menus. No TCP listener or live
SeaTalk/Google/provider service is used.


Polling tests never start real timers or call GitHub/SeaTalk. Temporary state lives outside the
workspace and uses fake tokens only. Dashboard DOM fakes verify independent setup badges, both cards always visible,
seed controls, poll times/errors and escaping. Packaging fixtures verify polling-only acceptance
and missing detector/SeaTalk rejection and optional group acceptance. Real GitHub permissions/responses, Demo System outbound
HTTPS and actual SeaTalk group delivery remain unverified by offline checks.

## GitHub durability, cards and retries

- `github-sheets.test.js`: injected Sheets transport checks startup load ordering, fail-closed
  reads, valid-row recovery with blank/invalid/duplicate row warnings, append/removal, queued
  writes, D:E change-only updates, retained dirty state, restart persistence, read-only seeds
  and the 40000-character cap. File fallback is covered
  by `github-poller.test.js`. No real Google access is performed.
- `github-card.test.js`: exact opened/reopened/updated JSON, drafts, force pushes, missing commits,
  bounded and neutralized text, URL restrictions, API-rejection fallback/memory, no fallback for
  network/5xx errors, test-alert form reporting, SeaTalk error properties.
- `github-retries.test.js`: fake clock/timers check a single event per pending alert, every backoff
  step, 20-attempt and 24-hour cutoffs, recovery and safe diagnostics, cancellation and concurrency.
- `github-poller.test.js`: persisted advancement on retry completion/give-up, no backlog or compares
  while unconfigured, budget warning and both signal handlers executed in VM with offline fakes.
- `github-server.test.js`: loopback fake SeaTalk verifies the test-alert API reports the delivered
  form and sends an updated sample card. No real service credentials are used.

Live SeaTalk redirect schema/client behavior (use Gửi alert thử), GitHub response semantics/lag,
Demo System outbound access and deployed Google writes remain unverified. DOM fakes verify
content/SSE behavior; browser layout is a manual check.

## GitHub dashboard settings

`github-settings.test.js` uses temporary files, fake Sheets HTTP transport/queue, injected timers
and the actual HTTP handler in a VM. It checks role/origin boundaries, type/alphabet/length,
clear-to-env precedence, audit fields, RAW A:D persistence/restart, read/write failures,
owner-only ID exposure, load-before-send and dynamic groups for retries. Dashboard DOM fakes
check owner forms, status sources, save requests, escaped values and error/success copy.
The startup callback is executed with held registry/settings loads to prove polling waits.
`dashboard-feedback.test.js` also verifies both setup cards/badges, five event columns,
commit caps/counts, draft/force-push labels, URL restrictions and message escaping.
The packager runs only against generated fixture configuration; no workspace credentials or
live GitHub/Google/SeaTalk endpoints are used. Deployed GitHubSettings writes, persistence after
a fresh ZIP, delivery to a changed group and test-alert redirect acceptance remain unverified.

Registry review regression tests verify original row positions after gaps, add/remove blocking,
repair recovery, failed head writes across warning refresh, full-block-write before tail-clear,
no clear after a failed write and restart with duplicates after a failed tail clear. Card tests
verify requester email stays out of the group message. DOM fakes escape row-number warnings.

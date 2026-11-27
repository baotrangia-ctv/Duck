# Architecture

## Component flow

```mermaid
flowchart TD
  ST -->|POST feedback callback| FB[Feedback bot context]
  FB --> FE[feedback-extractor and feedback-flow]
  FE --> FC[feedback card and sender-only callbacks]
  FC --> FS[FeedbackSheetsClient]
  FS --> SC[SheetsClient shared transport]
  GS --> SC
  SC --> SA
  FE --> STORE
  ST[SeaTalk Open Platform] -->|POST callback aliases| WH[handleWebhook]
  WH --> PARSE[parseSeaTalkEvent]
  WH -->|new message| ROUTE[processTask and route selection]
  ROUTE --> EXT[createTaskExtractor]
  EXT --> RULES[rules and local parsing]
  EXT --> CHAT[Chatflow or Compass when configured]
  ROUTE --> SESSION[threadSessions and drafts]
  SESSION --> CARD[SeaTalk interactive card via SeaTalkClient]
  CARD -->|Confirm click| CONF[confirmTask]
  CONF --> GS[GoogleSheetsClient]
  GS -->|append TODO row| SHEET[Google Sheets]
  CONF -->|assignment card| PIC[SeaTalk PIC card]
  PIC -->|task:ack:id| ACK[handleTaskAcknowledgement]
  ACK -->|re-read and update status| GS
  ACK -->|replace card| PIC
  CONF -->|card update| CARD
  WH --> STORE[messages, processing state]
  STORE --> SSE["GET /api/stream SSE"]
  SSE --> DASH[public/app.js dashboard]
  GS --> SA[Google service-account token provider]
  SA -->|JWT bearer grant| GT[Google token endpoint]
  GT -->|access token| SA
  SA -->|Bearer token| GS
  BROWSER[Browser] -->|session cookie| ACL[access-control and allowlist]
  ACL --> DASH[public/app.js dashboard]
  BROWSER -->|Google sign-in| LOGIN[google-login]
  LOGIN -->|openid email| G[Google OAuth]
  LOGIN -->|signed session cookie| BROWSER
```

For the message routing and card destination details, see [flows](flows.md) and the
README/source mismatch in [gotchas](gotchas.md).

## Module responsibilities and dependency direction

| Module | Imports | Responsibility |
|---|---|---|
| server.js | All src modules listed below | Owns HTTP routing, wiring, mutable process state, and end-to-end flow |
| src/task-extractor.js | node:fs, node:url | Reads policy files and implements extraction/date logic and optional LLM calls |
| src/google-sheets.js | sheets-client.js, sheet-task-updates.js | Google Sheets API calls, row conversion/search, access status and serialized writes |
| src/feedback-config.js | No project modules | Optional feedback group and public signing-secret guard |
| src/feedback-extractor.js | message-mentions.js, node:fs | Closed category/type enums, rule policy and optional providers |
| src/feedback-flow.js | feedback-card.js, feedback-routing.js, confirmation-auth.js, feedback-sheets.js | Independent sender-only feedback draft lifecycle |
| src/feedback-card.js, src/feedback-routing.js | No project modules | Feedback cards and additive callback grammar |
| src/feedback-duplicates.js | No project modules | Pure normalization, containment and Jaccard duplicate hints |
| src/feedback-sheets.js | sheets-client.js, sheet-text.js, feedback-duplicates.js | Feedback row contract and Vietnam-local date |
| src/sheets-client.js | No project modules | Shared REST transport, access checks, numeric IDs and serialization |
| src/message-mentions.js | No project modules | Verified leading mention spans, shared with reminders |
| src/google-service-account.js | node:crypto, node:fs | Loads a service-account key, signs JWT assertions and caches access tokens |
| src/allowlist.js | node:fs | Reloads owner/viewer email lists on mtime changes and fails closed |
| src/session.js | node:crypto, node:fs, node:path | Signs, verifies, renews and clears dashboard session cookies; persists a generated key when needed |
| src/google-login.js | node:crypto, session.js | Handles state-bound Google login and verified-email allowlisting |
| src/access-control.js | No project modules | Pure route-role table, loopback and same-origin checks |
| src/github-poller.js | github-webhook.js, node:fs, node:path | Injected GitHub REST polling, scheduler, cursor persistence and rate-limit state |
| src/github-watch.js | github-webhook.js | Shared alert queue/dedupe, webhook verification, bounded events and dedicated SeaTalk delivery |
| src/github-repos.js | github-sheets.js, github-webhook.js, node:fs | Sheet registry, or atomic file fallback, merged with immutable seeds |
| src/github-sheets.js | sheets-client.js, github-webhook.js | Dedicated A:E registry and changed-head persistence through shared transport/queue |
| src/github-settings.js | github-sheets.js transport, node:fs | Queued A:D settings or atomic file, env fallback and role-safe status |
| src/github-card.js | none | Sanitized concise cards, restricted redirect URLs |
| src/seatalk.js | deadline-status.js | SeaTalk API client and outbound card/text builders |
| src/thread-sessions.js | No project modules | Pure session/task/clarification model and message-based routing |
| src/confirmation-auth.js | No project modules | Identity normalization and authorization predicates |
| src/confirmation-routing.js | No project modules | Parses callback button values into actions |
| src/task-acknowledgement.js | confirmation-auth.js, seatalk.js | Re-reads Sheet rows and applies a fail-closed PIC acknowledgement |
| src/sheet-task-updates.js | No project modules | Update intent, status parsing, row mapping and fuzzy matching |

The direction is server.js → independent domain modules. google-sheets.js also imports the
row-conversion/search helpers from sheet-task-updates.js. Modules use Node built-ins and
global fetch; there is no runtime package dependency graph.

Google Sheet rows use columns A:I. Column I stores the task creator's lowercase email, which
survives server restarts and participates in written-task edit authorization. Add the `Creator`
header manually in I1 of the live sheet; the application does not write headers. The PIC or
Creator can edit Priority, Deadline, and Status on a written task.
New tasks start as TODO. The PIC assignment card does not change that value; the PIC-only
acknowledgement handler re-reads the row and changes TODO to IN PROGRESS with a fresh UpdatedAt.

## Process-local state

| State | Key / content | Creation and cleanup | Restart consequence |
|---|---|---|---|
| GitHub poll state | repoKey → initialized, etag, prs number→headSha, lastPollAt, lastError, truncated | Changed heads/initialized in GitHubRepos D:E; atomic file fallback without Sheet; failed reads block polling | Restores Sheet baseline/heads across ZIPs; missing local file silently baselines again |
| GitHub poll scheduler | Single injected timeout; running, invalidToken, pausedUntil, nextPollAt | First tick ~10s, later default 30s ticks; no concurrent cycles, sequential repos; SIGINT/SIGTERM call stop | Pause and invalid-token latch reset |
| GitHub watcher | Last 100 events, 1000 delivery IDs, 2000 alert IDs, in-flight promise per alert | Both modes share delivery; one event per pending alert, bounded backoff and terminal head advancement | Events and dedupe are lost; at-least-once repeats remain possible |
| messages | Array keyed for duplicate search by (bot, record.id); id is event_id, parsed messageId, or a local synthetic ID. Records hold parsed data, raw payload, and processing state. | addMessage prepends newest first; capped at 100 per bot in server and live dashboard. DELETE /api/messages empties only this array. | Dashboard history and dedupe records are lost. |
| feedbackDrafts | draftId → original sender identity, fields, source record, card ID, queue and state | Created for each nonempty feedback message; expires after 24 h, or 10 min after a write; message/click activity prunes and releases source references; history clear does not remove drafts | Unconfirmed cards cannot be resumed; written state and click idempotence are process-local |
| clients | Set of open SSE response objects | Added by handleStream; removed on response close or auth recheck | Browser reconnects and receives a fresh snapshot. |
| googleLogin.states | Random state → expiration timestamp | Created by `GET /auth/login`; expires after 10 minutes and is consumed once by the callback | Pending login handshakes fail. |
| threadSessions | Key is group:<groupId>:thread:<threadId-or-messageId>, single:<employeeCode>, or sender:<senderId>; value holds target, tasks keyed by shortId, and pendingClarifications keyed by clarifyId. | Created on first routed message; no runtime eviction | Drafts, short IDs, routing history, and pending clarification choices disappear. |
| confirmationDrafts | task:confirm:<draftId> → threadKey, shortId, recordId, draftId | Added before sending a confirmation card; replaced/removed on resend, send failure, or successful write; no TTL | Old cards refer to an unknown draft and cannot be confirmed. |
| sheetUpdateDrafts | updateId → Sheet row, fields, PIC/Creator identity, and promise guards | Created for a Sheet-update card; removed after successful confirmation; failures may leave it in memory; no TTL | Existing update cards cannot be confirmed. |
| sheetMessageReferences | SeaTalk message ID → numeric Sheet Task ID | Recorded for sent assignment/update messages; no TTL or size cap | Quoting an old remembered message no longer finds its Sheet task. |

The session cookie is signed and stateless; the server checks its email against the current
allowlist on every request. Role changes therefore apply without rewriting the cookie.
threadSessions and its task maps are not size-limited. The message cap does not cap those maps.
confirmationDrafts, sheetUpdateDrafts, and sheetMessageReferences also have no general size
limit; their entries are removed only on specific flow paths. The service-account access token
and the last Sheet access check are cached in memory by their respective Google modules.

## Concurrency guards

| Guard | Scope | Race prevented |
|---|---|---|
| task.confirmPromise | One thread task | Two Confirm callbacks writing the same draft concurrently |
| task.fieldUpdatePromise | One thread task | Overlapping priority/deadline card redraws |
| clarification.promise | One pending clarification | Duplicate choice callbacks creating/routing a task twice |
| pending.fieldUpdatePromise | One Sheet-update draft | Overlapping field changes/redraws for its card |
| pending.confirmPromise | One Sheet-update draft | Duplicate update confirmations writing the same row concurrently |
| GoogleSheetsClient.appendQueue | One client instance | Append/update operations interleaving; especially max(ID)+1 read then append |

These guards are local to one Node process. appendQueue does not coordinate multiple server
instances and does not make max(ID)+1 safe across replicas.

## Fire-and-forget processing

handleWebhook sends the HTTP response without awaiting processTask or interaction handlers
(void processTask(...)). API clients therefore receive callback acknowledgment before
extraction, card delivery, or Sheet work finishes. Handled failures are written to the
record's extraction/sheet/confirmation state and broadcast as processing SSE packets; they
are not returned as the webhook response.


## Two bot contexts

server.js wires `{ id, seatalk, signingSecret, sheets, extractor }` plus enabled/write flags.
Task aliases retain their existing task-specific orchestration. The feedback callback passes
its own context to signature validation, deduplication and initial processing. It dispatches
only mention/DM records to feedback-flow; thread events are visible but never extracted.
Task lookup helpers filter out feedback records even if both bots receive the same event ID.
SSE message records and processing packets include bot; the dashboard filters without separate
streams. DELETE /api/messages clears both tabs' visible history only.

Feedback uses a serial promise queue per draft for Type changes, card redraws and Confirm.
Authorization runs before queuing and fails closed through the existing unwritten-task identity
predicate. A successful append sets state to written before card update; a redraw failure cannot
trigger another append. A failed append returns to draft for an explicit retry. As with tasks,
a transport failure after Google committed a write can leave its outcome uncertain; there is no
durable cross-process idempotency key. The shared transport owns one queue per client, not one
queue across the two different spreadsheets or across replicas.

Feedback appends A:J. One queued A2:J read derives numbering and up to three duplicate hints
for new-row Note only; duplicateOf travels in the Sheet result to the completed card and dashboard.

After a successful PIC acknowledgement changes TODO to IN PROGRESS, Tasks DMs the Creator.
Creator resolution uses cached employee code, then the Sheet Creator email lookup; self and
unresolved recipients are skipped in processing state. Repeated clicks never notify the Creator.
DM errors remain in confirmation.error without undoing the write or preventing card refresh.

Tasks group/thread messages require a verified bot mention, including quoted updates, reminders
and draft revisions: mention @bot again on every follow-up. Bare @name text is insufficient.
Mention spans must match mentioned_list; explicit app_id/bot_id must match the receiving app.
Mention-specific event delivery also attests a routing mention without person identity. Generic
thread deliveries without a bot identity fail closed. Subscriber DMs and button clicks continue
to work; click identity checks are unchanged. Ignored messages have ignored_no_mention state
and remain visible through the existing dashboard/SSE path. Feedback routing is unchanged.

## No-PIC triage

Tasks routes addressed messages before creating any draft:

    verified bot mention / subscriber DM
      -> reminder command / quoted draft or task / Task ID update: existing route
      -> list request (person mentions are filters): read-only task listing
      -> explicit assignment PIC: existing task draft route
      -> Sheet link request: link or Vietnamese configuration notice
      -> anything else: three-choice intent menu; no draft or Sheet access

The list choice asks for filters; the next mentioned request, such as `@bot list task P0
chưa xong`, is independently classified. After choosing list, a filter-only follow-up such as `@bot P0`
also works for that sender in the same conversation until the menu expires; a consumed filter
request needs the list choice again or an explicit list request. Assignment help shows `@bot @PIC nội dung task,
deadline, priority`. The new additive grammar is `task-intent:<32 lowercase hex>:link|list|assign`;
existing task/feedback values are unchanged. Only the original sender can click, failing
closed for absent identity. Menus expire after 15 minutes, prune on access, and cap at 500.

Lists support TODO, IN PROGRESS, DONE, NOT DO, open tasks, PIC, creator, priority and deadline
scopes (overdue, today, Monday–Sunday this week, month). “Của tôi/mình” uses the sender email.
A verified person mention/email is a list filter; a bare name matches an email local part.
Overdue excludes DONE/NOT DO. “DONE tuần này” filters deadline, since A–I has no completion-date
column. The Vietnam calendar supplies dates. Results sort by deadline then ID, show up to 15
lines (#ID, task, PIC, status, deadline, priority), and include the remainder count plus Sheet
link when truncated. No Creator/timestamp columns are exposed in results. Listings work with
writes disabled and require configured/authorized Sheets; they only read A2:I. No new env
variables or gid lookup are required. Restart loses menus; users can mention the bot again.

Calendar deadlines now share month/quarter/year phrase recognition between deterministic
normalization and extraction. “Cuối/hết” uses the last calendar day, “đầu” the first;
“giữa tháng” is day 15, “giữa quý” the 15th of its middle month, and “giữa năm” June 30.
Explicit numbered months without a year use the reference year, even if past. Relative
previous/next periods preserve direction across year boundaries. Weekends, EOD and provider
strict MM/DD/YYYY precedence remain unchanged. The default Vietnam reference date is captured
per extraction, so long-lived processes cross midnight correctly; explicitly pinned evaluation
dates stay fixed. Provider prompts include current month/quarter/year ends. No reminder or
Sheet date contract changes are needed. Restart after editing policy files loaded at import.

## Durable GitHub registry

When GITHUB_REPOS_SPREADSHEET_ID (default Tasks spreadsheet ID) is present, create the
GITHUB_REPOS_SHEET_NAME tab (default GitHubRepos) manually. A:E headers are `Repo | Added By |
Added At | PR Heads | Last Poll At`. The shared service account needs Editor. No headers are
written, and Tasks/Feedback columns and write flags are independent.
The Sheet loads before polling and replaces local files as source of truth. Read failures block
polling and all registry writes until a later read succeeds. Fully blank rows are skipped. Invalid
or duplicate nonblank rows are omitted from polling, with their Sheet row numbers shown as a
dashboard warning; valid repos keep polling and their D:E writes retain the original row positions.
Add/remove returns 409 until repair; warning snapshots are re-read on the next cycle/mutation so
fixed rows resume without restart. No invalid rows are silently deleted by a registry mutation.
Registrations append. Removal writes the complete A2:E{n+1} block first, then clears only the
A{n+2}:E leftover tail (A2:E when removing the final repo), through the shared client queue.
Failed rewrites keep the desired block in memory for retry. A crash after writing but before tail
clear can leave duplicates, which restart detects and warns about instead of losing all repos.
PR heads update only D:E when initialized/heads change, with pending writes retried after failures. Last Poll At in Sheets records the last changed-state write,
while dashboard poll timestamps remain current. JSON is below 40000 characters; oldest PR
numbers are dropped with a truncated flag. Seeds merge read-only and are never inserted into
Sheets; seed-only heads therefore remain process-local. Existing registered seed rows retain heads.
With no spreadsheet configured, both atomic local files remain available for development.
Offline github-sheets tests cover load ordering, fail-closed reads, partial row warnings, mutation
queues, change-only head writes, retry, cap and restart persistence; no deployed Google access is verified.

GitHub detection feeds the watcher's single-entry retry queue. Its injectable timer serves both
polling and webhook-only mode; completion/give-up advances the poller's heads and queued Sheet
persistence. Unconfigured sends bypass queuing and silently advance baselines. `github-card.js`
owns bounded, neutralized card text and HTTPS github.com redirect links; the watcher remembers
API-level button rejection and sends plain-link fallback cards until restart. SIGINT/SIGTERM
stop both schedulers. Retry/event history remains in memory.

## Website GitHub group configuration

Owners save the target group through `PUT /api/github/settings` on the GitHub dashboard.
Manually create the `GitHubSettings` tab (override `GITHUB_SETTINGS_SHEET_NAME`) in the registry
spreadsheet with `Key | Value | Updated By | Updated At` (A:D); the service account needs Editor.
The nonempty `alert_group_id` value overrides `GITHUB_ALERT_SEATALK_GROUP_ID`; clearing it restores
the env fallback. Without a spreadsheet, `.data/github-settings.json` is the atomic local fallback.
Settings and repos load before the first scheduled poll; webhook dispatch and sends also await
loading. Settings read errors block settings writes and display a safe warning while retaining
the env fallback. The watcher reads the group at each send, including pending retries, so changes
need no restart and never replay completed alerts. Only owner GET responses expose the actual
ID; viewers and shared SSE see a configured marker. Sheet-backed settings survive fresh ZIPs;
local files must be retained separately. Live writes, fresh-ZIP persistence, new-group delivery
and SeaTalk redirect acceptance remain unverified by offline tests.

Both Quick Setup cards remain visible with independent configured badges. Recent events use
five columns and escaped commit first lines (three shown, five stored), draft/force-push labels
and validated github.com commit/compare links; the source marker appears below the event label.

Test alert cards use the fixed text `Tin nhắn thử từ dashboard`. The requester email stays in
server diagnostics and the owner-only test-alert response; it is never posted into the group.

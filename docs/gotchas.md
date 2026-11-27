# Gotchas

Ordered roughly by blast radius.

## Allowlist errors fail closed

- **What:** Missing or malformed `.auth/allowlist.json` denies access. After a valid config has
  loaded, an invalid edit keeps the last valid owner/viewer lists; deletion denies everyone.
- **Why:** Dashboard/API access must not become public when the allowlist cannot be read.
- **Where:** src/allowlist.js and `AUTH_ALLOWLIST_PATH`.
- **Do:** Copy `allowlist.example.json` to `.auth/allowlist.json`, keep valid JSON arrays for
  `owners` and `viewers`, then verify account changes take effect without restart.

## SeaTalk webhook stays public

- **What:** Dashboard authentication does not protect `/callback`, `/seatalk/callback`, or
  `/webhook/seatalk`. An empty `TASKS_SEATALK_SIGNING_SECRET` accepts unsigned requests.
- **Why:** SeaTalk is server-to-server and does not send a browser session cookie.
- **Where:** server.js startup safety and handleWebhook/signaturesMatch.
- **Do:** Set `TASKS_SEATALK_SIGNING_SECRET` before binding to a non-loopback host. The server refuses
  non-loopback startup when the secret is empty. `AUTH_DISABLED=true` is loopback-only too.

## Diagnosing missing SeaTalk events

- **What:** Runtime logs emit `SeaTalk webhook:` entries for accepted/verification events,
  missing/mismatched signatures, invalid JSON, and oversized bodies. Logs contain status,
  outcome, a bounded event type and processing/deduplication flags, never message text,
  email, raw payload or signature values.
- **Do:** If a new mention produces no entry, check SeaTalk Event Callback delivery history,
  published callback URL, event subscriptions and bot membership. If it produces 401, check
  the signing secret and delivery Signature header; keep signature verification enabled.
  Accepted events are stored even when extraction is filtered. Inbox state resets on deploy.

## Session continuity depends on its signing secret

- **What:** Dashboard sessions are signed cookies checked against the current allowlist on every
  request. Without an explicit secret, the server persists a generated key at `.auth/session-secret`.
- **Why:** The same key keeps sessions valid across restarts; changing or losing it invalidates
  every existing cookie.
- **Where:** src/session.js and `AUTH_SESSION_SECRET`.
- **Do:** Keep `.auth/` private and persistent. If you set `AUTH_SESSION_SECRET`, preserve the
  same value between restarts.

## Google login host and error diagnostics

- **What:** OAuth state uses a host-bound cookie and a signed ten-minute value. Open the app on
  the host and port in `GOOGLE_OAUTH_REDIRECT_URI`; `/auth/login` canonicalizes other hosts.
- **Why:** A callback on a different host cannot receive the state cookie. A changed session
  secret also invalidates a state already issued before restart.
- **Do:** Check `/login?error=<code>` and the matching `Google login:` server log line first.
  The code separates configuration, state, cookie, token, userinfo, verification, and allowlist
  failures without putting credentials in the redirect.

## Google reports redirect_uri_mismatch

- **What:** Google rejects the authorization request before the callback runs when the redirect
  URI does not exactly match an Authorized redirect URI.
- **Why:** Scheme, host, port, and path are compared exactly; the matching OAuth client must be
  type Web application.
- **Where:** The startup line `Google login: redirect URI sent to Google = ...` shows the value
  sent by this server.
- **Do:** Compare that value with the matching client's Authorized redirect URIs. Google's error
  page **error details** shows the exact `redirect_uri` received. After changing the URI in Cloud
  Console, allow a few minutes for the change to apply.

## Dashboard shows local@dev

- **What:** The dashboard is running with `AUTH_DISABLED=true`; requests are represented by the
  local owner `local@dev` without a Google session.
- **Why:** This bypass is intended only as a temporary escape hatch for automated local checks.
- **Do:** In PowerShell run `Remove-Item Env:AUTH_DISABLED -ErrorAction SilentlyContinue`, delete
  the `AUTH_DISABLED` line from `.env` if present without copying its value elsewhere, then restart
  the server.

## README and current confirmation-card destination disagree

- **What:** README describes an interactive card sent by DM plus text in the group thread and
  says group chat does not accept interactive_message. Current sendConfirmationCard passes
  buildConfirmationMessage to seatalk.sendReply(session.target); group targets use
  sendGroupChat with thread_id. A test expects a group-thread interactive confirmation.
- **Why:** Onboarding docs must not promise the README flow as current runtime behavior.
- **Where:** server.js sendConfirmationCard; src/seatalk.js sendReply/sendGroupChat;
  test/task-extractor.test.js “SeaTalk sends an interactive confirmation into the source group thread”.
- **Do:** Treat code/tests as current behavior and verify the deployed SeaTalk app before
  changing the destination. The documentation task did not alter runtime code.

## Most application state disappears on restart

- **What:** messages is capped at 100 per bot; sessions, tasks, drafts, Sheet message references,
  pending clarifications, and SSE clients are process-local. Most maps have no eviction.
- **Why:** Old cards may point to missing drafts; quoted message IDs may no longer resolve.
  DELETE /api/messages clears only the visible message array, not sessions or drafts.
- **Where:** server.js state declarations and addMessage; src/thread-sessions.js.
- **Do:** Do not describe this as durable storage. The service-account key is stored outside
  Git, while access tokens are cached only in memory and fetched again after restart.

## Confirmation click authorization fails open without identity

- **What:** isConfirmationClickAuthorized returns true if SeaTalk supplies no comparable
  clicker identity. Clarification and Sheet-update clicks fail closed; Sheet-update authorization
  requires the PIC email.
- **Why:** Changing one predicate without considering stale/missing SeaTalk clicker fields can
  alter who may confirm tasks.
- **Where:** src/confirmation-auth.js.
- **Do:** Preserve this distinction deliberately and test known, unknown, and mismatched identities.

## PIC receipt is an explicit task acknowledgement

- **What:** Sending the assignment card leaves a new task in TODO. Only a click whose email equals
  the PIC email in the Sheet row can change TODO to IN PROGRESS.
- **Why:** Delivery of a DM does not establish that the PIC accepted the task. The callback must
  re-read the Sheet row so it still works after process-local task state is lost on restart.
- **Where:** src/task-acknowledgement.js, src/confirmation-auth.js, and server.js handleWebhook.
- **Do:** Keep the acknowledgement check fail-closed, refresh UpdatedAt only on TODO → IN PROGRESS,
  preserve the rest of the row, and leave DONE/NOT DO/IN PROGRESS unchanged on repeated clicks.

## Sheet IDs and deduplication are process-local assumptions

- **What:** nextTaskId reads max(ID)+1, then appendTask writes under appendQueue. Event
  deduplication searches only the retained messages array; a duplicate is retried only when
  the saved record has sheet.status=failed and writes are enabled.
- **Why:** appendQueue protects one GoogleSheetsClient instance, not multiple server processes.
  Once an event record is evicted from the per-bot 100-message history, the same event may be processed
  again without the duplicate-retry check.
- **Where:** src/google-sheets.js appendQueue/nextTaskId/appendTask; server.js addMessage and
  handleWebhook.
- **Do:** Do not claim multi-instance-safe IDs or durable idempotency.

## Priority policy and deterministic inference can diverge

- **What:** TASK_PRIORITY_POLICY.md says an explicit label wins over urgency. extractLabeledFields
  can preserve a labeled Priority field, but inferPriorityFromText scans P2/normal first,
  then P0/urgent, then P1/important. A conflicting unlabeled token and urgency can resolve
  according to this scan order rather than the policy precedence.
- **Why:** A behavior change could silently affect the rules-only baseline and disagree with
  the LLM prompt's policy.
- **Where:** src/task-extractor.js extractLabeledFields, inferPriorityFromText, and createTaskExtractor.
- **Do:** Add conflicting-signal fixtures and align rule, code, few-shot examples, and tests before
  changing priority resolution.

## Task-name matching is not wired into server routing

- **What:** detectTaskIntent can return query text and GoogleSheetsClient has findTasksByText,
  but processSheetTaskUpdate requires taskId and returns task_id_required when a query has no ID.
- **Why:** Describing “update a task by name” as an operational flow would promise behavior
  that the current server orchestration does not use.
- **Where:** src/sheet-task-updates.js detectTaskIntent/findMatchingSheetTasks;
  src/google-sheets.js findTasksByText; server.js processSheetTaskUpdate.
- **Do:** Use a Sheet Task ID or quote a remembered task message. Treat name-based lookup as
  unimplemented until the server calls the matcher.

## Every group and thread follow-up requires a bot mention

- **What:** shouldProcessMessage calls isBotAddressed, which validates mentioned_list spans
  and bot routing identity. Quotes, task update keywords and reminders do not bypass it.
- **Why:** Unaddressed conversation must never extract, revise drafts or produce replies.
- **Where:** src/message-mentions.js and server.js handleWebhook.
- **Do:** Mention @bot again when revising a draft or quoting a written task. Button clicks
  remain independent of the message gate and retain their identity checks.

## Reminder delivery depends on PIC employee-code resolution

- **What:** Column C stores an email, so reminders first use in-memory PIC codes and then a
  SeaTalk contacts lookup, with positive email/code matches cached in memory.
- **Why:** After restart the memory shortcut is lost. The documented response uses `employees`,
  not `results`, and an email may match both current and terminated employees.
- **Where:** src/seatalk.js getEmployeeCodeByEmail and server.js reminder resolver.
- **Do:** Enable the app's **Get Employee Code with Email** permission with owner authorization.
  HTTP 200 / API code 103 is a permission error, not success. A missing code skips that ID; API errors
  fail only that ID. Each task gets its own DM, and repeated commands send fresh reminders.

## Reminder deadlines and DONE clicks use current Sheet state

- **What:** Reminders skip DONE/NOT DO rows. Deadline text accepts mm/dd/yyyy, yyyy-mm-dd and
  mm/dd in the current Vietnam year. Invalid dates show `Chưa xác định Deadline`.
- **Why:** Day comparisons must use Asia/Ho_Chi_Minh calendar dates, including near midnight UTC.
  JavaScript date rollover must not turn an invalid date such as 31/02 into a valid deadline.
- **Where:** src/deadline-status.js, src/task-reminder.js, src/task-done.js.
- **Do:** Keep `task:done:<sheetTaskId>` additive and PIC-only. Re-read the row on each click;
  compare the current status before setting DONE and UpdatedAt. Concurrent clicks are serialized
  per task in this process. External Sheet edits are not covered by a distributed lock.
  `skipSheet` reminder demos must not read Sheets or send any message.

## Rule markdown is only loaded at module import

- **What:** The three rules are synchronously read once and placed in EXTRACTION_PROMPT.
- **Why:** Editing a rule does not update an already-running process; deterministic parsing is
  also implemented separately in code.
- **Where:** src/task-extractor.js readRuleFile/createTaskExtractor.
- **Do:** Restart the server and keep rule text, code, prompt examples, fixtures, and tests aligned.

## Identity changes after a task is written

- **What:** An unwritten draft is editable by its creator identity (email, employee_code, or
  SeaTalk ID). Once written, PIC and Creator emails may edit Priority, Deadline, and Status.
  A blank Creator cell on a Sheet row leaves permission with the PIC only. Changing PIC through
  chat is unsupported.
- **Why:** The written-task Creator comes from column I and must survive whole-row updates; an
  omitted Creator value must not erase it. Card-confirmed Creator edits must notify the PIC.
- **Where:** src/confirmation-auth.js and server.js processTask/processSheetTaskUpdateById.
- **Do:** Cover creator, PIC, missing identity, legacy blank Creator, mismatch, row preservation,
  and PIC notification routing in tests. Add the live sheet's `Creator` header manually in I1.

## Service account needs explicit Sheet sharing

- **What:** The service-account key defaults to `.auth/google-service-account.json`; Google
  Sheets does not grant that account access to a spreadsheet automatically.
- **Why:** A valid service-account token can still receive HTTP 403 until the Sheet is shared.
- **Where:** src/google-service-account.js, src/google-sheets.js, and
  `GET /api/google/status`.
- **Do:** Share the Sheet with the key's `client_email` as Editor. Keep `.auth/`, `.env`, and
  service-account keys out of Git and output; use `.env.example` for variable names.

## README contains a checkout-specific path

- **What:** The local quick-start example points to C:\_Code\craftland\AlphaIntel, which is not
  this checkout path.
- **Why:** Copying it literally can send a developer to a nonexistent directory.
- **Where:** README.md under “Chạy local”.
- **Do:** Treat the README path as an example, not a portable path; use your current repository
  root instead.

Deadline migration: legacy USER_ENTERED date strings depended on Sheet locale, and inserted
rows without a date format could display a serial such as `46346`. Task writes now use JSON
numeric date serials and explicitly format that row's D as DATE `MM/dd/yyyy` after each append
or update, inside the write queue. Owners should set all of column D to that custom date format
and choose a month-first Sheet locale (for example United States) for manual MM/DD/YYYY entry.
Review/convert existing DD/MM/YYYY text and any wrongly parsed ambiguous dates manually;
formatting alone cannot recover their intended date. Reads recover five-digit whole-day serials
in 2000–2099 as MM/DD/YYYY for cards/reminders, and the next update writes a numeric date and
reapplies the format. Numeric cells heal immediately when the owner formats D; serial text
requires a row update. The value and format writes are separate requests: a formatting failure
is reported after the row may already have been saved, so inspect before retrying an append.
See [Google Sheets setup](integrations-and-config.md#google-sheets). Short no-year reminder
values are month-first in the current Vietnam year.


## Feedback uses its own identity, configuration and transient state

- Feedback callback aliases are public server-to-server routes, verified against
  FEEDBACK_SEATALK_SIGNING_SECRET. Do not point both SeaTalk apps at the task callback.
  An incomplete feedback app/Sheet configuration returns 503; task routes keep working.
- Task confirmation's legacy missing-identity behavior remains unchanged. Feedback reuses
  the fail-closed unwritten-task identity predicate, so only the original sender can act.
  Missing sender email blocks the Sheet write even when employee_code authorizes the click.
- feedbackDrafts and dedupe records disappear on restart. Ask senders to submit unconfirmed
  reports again after deployment. History is capped at 100 per bot and DELETE clears
  both tabs, but neither operation clears drafts. No durable exactly-once guarantee exists.
- A successful write followed by failed card update stays written; retrying Confirm redraws
  without appending. An uncertain append transport outcome must be checked against the Sheet
  before manually retrying. IDs and append queues are only safe within one process/client.
- Attachment file IDs are not downloadable URLs. Only URLs present in text are extracted;
  media payload URLs remain unverified and Reference defaults to N/A.
- Feedback Type suggestions can be corrected by the sender; Category cannot. Keyword rules
  can misclassify content. No feedback thread listener, reminders, status update or task-style
  clarification is implemented.

## Sheet free text uses literal input

`src/sheet-text.js` prefixes formula/control starts (`=`, `+`, `-`, `@`, tab, CR) with a single quote for USER_ENTERED. Feedback text columns and Task text are protected; numeric IDs, date cells and fixed defaults retain their types. References retain newlines.

Reminder Sheet reads use month-first `mm/dd` in the current Vietnam year, matching `mm/dd/yyyy`; ISO `yyyy-mm-dd` remains supported. Chat extraction input remains day-first.

Feedback drafts expire after 24 hours; written drafts remain for 10 minutes so repeated confirmations redraw without appending. Message/click activity prunes expired entries and releases record/payload references; no background timer is used. In-flight clicks/writes finish before pruning.

Tasks configuration uses `TASKS_SEATALK_*` / `TASKS_GOOGLE_SHEETS_*`; `TASK_EXTRACTOR` stays unchanged. Feedback uses its own `FEEDBACK_*` credentials, optional `FEEDBACK_SEATALK_ACCESS_TOKEN`, and `FEEDBACK_GOOGLE_SHEETS_RANGE` (default `A:J`). Legacy Tasks names remain accepted only through `src/env-names.js` with one names-only warning; new names take precedence and ZIPs emit only new names. Shared provider, service-account, OAuth/auth and `SEATALK_API_BASE_URL` settings remain unprefixed. See `docs/integrations-and-config.md` for the migration table.

Feedback writes now use A:J (Tasks remain A:I). Add Note in J1 manually and extend explicit
feedback range overrides through J. Duplicate hints never reject a report or modify existing rows;
matching and numbering share one queued A2:J read, with only process-local serialization.

After a successful PIC acknowledgement changes TODO to IN PROGRESS, Tasks DMs the Creator.
Creator resolution uses cached employee code, then the Sheet Creator email lookup; self and
unresolved recipients are skipped in processing state. Repeated clicks never notify the Creator.
DM errors remain in confirmation.error without undoing the write or preventing card refresh.

Tasks group/thread messages require a verified bot mention, including quoted updates, reminders
and draft revisions: mention @bot again on every follow-up. Bare @name text is insufficient.
Mention spans must match mentioned_list; explicit app_id/bot_id must match the receiving app.
Mention-specific event delivery also attests a routing mention without employee code/email.
Bot mentions may contain seatalk_id; that field alone is not a person marker. Generic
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

The Tasks intent menu uses three standalone button elements, one per row, in this order:
“Danh sách tasks hiện tại” (existing Sheet-link action), “Lọc tasks theo yêu cầu” (ask for
filters), and “Giao task mới” (assignment help). Existing callback values and sender checks
are preserved, so previously sent menus still work. No extra button_group is added.
Natural list requests such as “các task chưa xong”, “task chưa hoàn thành”, “lọc tasks chưa
done” and unaccented/NFD equivalents go directly to read-only listing without a menu click.
Unfinished means all statuses except DONE and NOT DO; greeting/help requests still show the menu.

Creator DONE notifications use the shared `src/creator-notification.js` resolver, also used
by acknowledgement. Only a successful status write sends the Vietnamese completion DM;
already-DONE, blocked, unauthorized, missing-row, failed-write and CAS-miss paths never send it.
Self/unresolved recipients are skipped; DM failures are recorded without preventing card refresh.

First-person giving queries (`task tôi/mình giao`, `tôi đã giao`, `tôi tạo/assign`,
`do tôi tạo`, bare `toi giao` / `tôi giao cho ai`) filter Creator by sender email.
Receiving queries (`của tôi`, `giao cho tôi`, `tôi đang/phải làm`) filter PIC.
Verified giving mentions filter Creator; bare third-person giving names keep prior behavior.
Filters combine with status, priority and deadline. Missing sender identity replies in Vietnamese
before any Sheet read; it never becomes an unrestricted list. Creator matches exact email
case-insensitively, or an exact local part for a bare-name filter.

Concrete first-person work now bypasses the no-PIC menu. `isSelfReference` in
`src/message-intent.js` recognizes tôi/mình/em plus cần, phải, sẽ, muốn, đang,
dự định, định or tự and a work word; it also recognizes direct làm/lo/nhận and
`để tôi/mình/em <verb>`. Accent folding supports common unaccented/NFD input,
with Unicode word boundaries. Viewing/filter/link/help requests and bare modals
are excluded. Query-first task phrases keep list routing; explicit PICs take precedence.
Reminders, quoted revisions and Task ID updates still use the earlier server routes.
Leading assignment imperatives retain unknown/help routing; task-content words
`assign task`, `giao task` and `log task` no longer suppress self-assignment.

The rules extractor removes whole `Trong hôm nay` / `trong hom nay` phrases and
first-person/modal wrappers, leaving the work description. Sender fallback supplies
PIC email; the existing server resolver uses the sender employee code for the card flow.
Explicit labels, email assignees and person mentions (including offset zero) win over fallback.
Vague `tôi cần giúp đỡ` still shows the three-option menu. These are deterministic
language heuristics, not general grammatical analysis; new phrasings need regression coverage.

## GitHub PR alerts: webhook and polling limitations

Webhook mode still needs a repo-admin-installed application/json webhook with the matching secret.
If an upstream gateway rejects inbound GitHub requests (for example APISIX returning HTML 403),
Node cannot fix that request. Polling uses outbound HTTPS to api.github.com (or the configured
Enterprise API) and needs outbound access verified separately on Demo System.

Polling latency is normally up to the interval plus cycle duration; a PR opened and closed
between polls can be missed. Initial baseline sends no old PR alerts. The configured GitHubRepos Sheet preserves registrations and heads across fresh ZIPs. In local
file fallback, losing the state file creates another silent baseline; retain both files to preserve
registrations and cursors. A Sheet read failure blocks polling and retries later. Seed-only repos
retain registration across deploys but rebaseline because read-only seeds are never inserted.

GitHub rate limits include other uses of the same token. Start around 25 repos at 30 seconds or increase the interval;
the 200-repo registration cap is not a throughput promise. Three pages cap the listing at 300 PRs;
truncated listings retain unseen cached heads. Pagination plus ETags can delay observing changes
that only affect later pages until page one's ETag changes. Compare cards show a bounded sample
of commits; force-push compare 404 falls back to at most 100 PR commits and marks truncation.

Fine-grained PATs must list every repo explicitly and may need organization approval. Use read
Pull requests and Contents permissions. Expiry/revocation produces a dashboard 401 error and stops
polling until restart; rotate GITHUB_TOKEN privately and restart. Tokens never belong in logs,
API status or error messages. Polling and webhook modes may coexist and share a bounded in-process
alert-ID cache. A reopened PR has PR_REOPENED in webhook mode versus PR_OPENED after poll removal,
so those distinct event types can each alert. History/dedupe reset on restart; delivery before a
crash preceding state persistence can be repeated. Missing webhook deliveries are not backfilled
by webhook mode itself. Polling only observes heads present in its next successful open listing.

The default/minimum polling interval is 30 seconds (maximum 3600). Startup and repo-list
changes estimate `repoCount * 3600 / interval`; above 3000 requests/hour the log and dashboard
warn without changing the interval. This leaves headroom under the 5000 authenticated requests/hour
budget; pagination, comparisons and other token usage consume more. Do not rely on 304 exemptions.
GitHub list responses can lag a push by a few seconds to about a minute; 30 seconds bounds our
scheduled wait, not GitHub's visibility delay or total end-to-end latency.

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

## GitHub concise cards and redirect fallback

PR cards use one title (100 chars), one format-1 description (1000 chars), and two redirect
buttons restricted to HTTPS github.com URLs. GitHub text is collapsed and markdown controls
neutralized; PR titles cap at 120 and commit first lines at 72, with five commit lines maximum.
Only bold is relied upon. The redirect schema is UNVERIFIED against the live SeaTalk platform.
An HTTP 2xx/4xx response with nonzero SeaTalk code triggers one immediate retry without buttons,
with a plain PR URL. Rejection is remembered until restart. Network and 5xx errors never trigger
this fallback. Events record alertForm (`buttons` or `fallback`); test-alert sends two sample
commits in an updated card and reports that form in API/dashboard. SeaTalk errors carry status
and code; rejection logs contain only numeric diagnostics. Offline github-card tests exercise
exact JSON, unsafe URLs, sanitization/lengths, fallback gates/memory and test-alert reporting.
Use **Gửi alert thử** only when a real-group check is authorized to verify client button behavior.

## GitHub retry and shutdown limits

Each pending alert reuses one event, with attempts and lastAttemptAt updated. Backoff is 30 s,
1 m, 2 m, 5 m, then 10 m; at 20 attempts or 24 hours the event is given_up and advances its head.
Webhook-only sends also have an injected retry timer. Queues/backoff are process-local, so restart
resets retry limits; only registrations and heads are durable. Missing sending configuration
advances polling heads without queuing old changes. Removing a repo cancels its retry entries.
SIGINT/SIGTERM stop poll/retry timers, including while startup is awaiting Sheet load. Safe event
errors expose HTTP status and numeric SeaTalk code, never exception bodies or tokens.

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

## GitHub registration returns 404 with a valid token

Successful token authentication does not prove repository access. GitHub can return 404 for a
private repo when a fine-grained token selects a different resource owner/repository, or its
organization approval is pending. Check the exact owner/name, Resource owner, repository
selection and approval status, then Pull requests/Contents read permissions. The dashboard
configured badge only reports credential presence; it does not certify access to every repo.
QUICK SETUP badges share a flex header with the kicker so inline badge padding cannot overlap
the first instruction; the card title and steps remain separate blocks.

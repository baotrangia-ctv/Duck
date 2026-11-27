# Runtime flows

These status names are the literal values written under record.processing. Not every event
touches all three status groups.

## 1. SeaTalk verification and signature check

1. A POST to /callback, /seatalk/callback, or /webhook/seatalk enters handleWebhook.
2. readRequestBody rejects bodies over 1,000,000 bytes with HTTP 413; malformed JSON returns 400.
3. For non-verification events, signaturesMatch checks the Signature header when
   TASKS_SEATALK_SIGNING_SECRET is set: SHA-256 of the raw request bytes followed by the
   secret encoded as Latin-1, compared with the lower-case hex Signature using a
   timing-safe comparison. Missing or invalid signatures return HTTP 401.
4. event_verification bypasses signature validation, is recorded with addMessage, and returns
   payload.event with HTTP 200. For ordinary events, addMessage records/deduplicates and
   the response is HTTP 200 with ok, received, and deduped.

No task extraction status is created for verification events.

## 2. New task → card → Confirm → Sheet → PIC acknowledgement

1. parseSeaTalkEvent normalizes a supported message event. shouldProcessMessage accepts it;
   processTask gets a thread session and calls resolveTaskRoute. An empty session routes new.
2. createNewTask makes draftId and shortId; processTaskForTask calls taskExtractor.extract.
   extraction.status moves to extracting (or rules) then complete, or failed. sheet.status
   starts at awaiting_confirmation.
3. draftFromFields and updateTaskFromDraft store the draft. sendConfirmationCard registers
   the callback and sends buildConfirmationMessage through seatalk.sendReply. For a group
   target, sendReply uses sendGroupChat and includes thread_id; a direct target uses
   sendSingleChat. confirmation.status is sending then sent, or not_configured/failed.
4. The interactive callback is parsed by parseConfirmationButtonValue and dispatched by
   handleWebhook to confirmTask. confirmTask checks the pending draft and confirmTaskInternal
   checks identity, PIC/deadline/task presence, the write flag, service-account configuration, and Sheet access.
5. Missing fields give sheet.status=missing_required_fields and confirmation.status=needs_revision.
   A disabled write flag gives paused/blocked; missing configuration or authorization gives
   not_configured/auth_required and blocked. These branches do not write a row.
6. On success, sheet.status moves to writing then written; confirmation.status moves to
   writing then confirmed. GoogleSheetsClient.appendTask allocates the Sheet Task ID and a row
   whose default status is TODO. sendTaskAssignmentNotification sends the PIC an interactive
   card with task:ack:<sheetTaskId>; updateConfirmationCardAfterConfirm replaces the creator's
   confirmation card with its completed shape. Card send/update failures are kept in
   confirmation.error after the Sheet write succeeds. Sheet write failure sets sheet/confirmation
   to failed.
7. The PIC card's button is a separate acknowledgement. handleTaskAcknowledgement re-reads the
   Sheet row by ID, requires the clicker's email to equal that row's PIC email, and checks the
   write flag plus Sheets configuration and authorization. Only TODO changes to IN PROGRESS;
   the write refreshes UpdatedAt and preserves all other columns. A repeated click or a row already
   in IN PROGRESS, DONE, or NOT DO does not write or downgrade the row. The card is replaced by a
   no-button state and the outcome is recorded with updateProcessing. Re-reading the row lets this
   work after a server restart.

The current source sends the interactive card to the source target; it does not implement the
README-described DM-card plus thread-text fallback. See [gotchas](gotchas.md).

## 3. Revising a draft

1. A thread message can find a task through quotedMessageId or resolveTaskRoute. An unwritten
   task may be revised only by its creator identity; processTaskForTask passes existing fields
   and up to six recent message-history entries as extractor context.
2. mergeRevisionFields changes only fields with an explicit revision signal. A reply without
   an explicit task quote can instead route to clarification when a session already has tasks.
3. After extraction, redrawConfirmationCard calls /messaging/v2/update with the existing
   message_id. On update failure or missing card identity, it logs and calls sendConfirmationCard
   to resend. extraction.status becomes complete; confirmation.status is sent or sending/failed.
4. Priority and deadline quick-pick buttons use updateDraftFieldAndRedraw; the same card is
   redrawn. A successful field edit leaves confirmation.status=sent.

## 4. Ambiguity and clarification

1. resolveTaskRoute returns new when the session has no tasks; otherwise an unquoted message
   routes clarify. processTask creates a pending clarification tied to the original sender.
2. sendClarificationCard displays up to five recent tasks and a new-task choice. The card has
   at most six buttons: one new choice and five task choices, grouped at no more than three
   buttons per group.
3. confirmation.status becomes clarifying then clarification_sent; send/config failures set
   not_configured or failed. Extraction is not run until a choice is clicked.
4. handleClarification authorizes the original sender, then creates a new task or routes to the
   selected shortId and calls processTaskForTask. clarification.promise deduplicates concurrent
   clicks; the pending choice is deleted after handling.

## 5. Updating a task already written

1. A quoted task message is resolved from the in-memory session. The PIC or Creator may request
   a change; processTask routes the request through requireReferencedSheetTaskUpdate.
2. processSheetTaskUpdateById re-reads the row, checks the row's PIC/Creator emails, and builds
   an update card or immediately applies a status-only change. An empty Creator cell allows only
   the PIC.
3. Confirm updates the existing row with updateTask, preserving the same Sheet row and ID.
   Column I's Creator value is carried through the write; if it is absent from update fields,
   GoogleSheetsClient reads the current cell before writing.
4. Card-confirmed edits attempt to DM the PIC. If the PIC employee code is unavailable, the
   Sheet update still succeeds and the notification error is recorded.

## 6. Phase 2: updating an existing Sheet task

1. detectTaskIntent recognizes update language and fields. A Sheet Task ID is parsed from text;
   a quoted SeaTalk assignment/update message can resolve through sheetMessageReferences.
2. processSheetTaskUpdate requires a task ID or quote. The helper can produce a task-name query,
   but current server orchestration does not use findTasksByText to resolve that query.
3. processSheetTaskUpdateById checks TASKS_GOOGLE_SHEETS_WRITE_ENABLED, service-account configuration,
   row existence,
   and PIC or Creator email authorization. A blank Creator cell means only the PIC is authorized.
   It applies requested priority/deadline/status.
4. Status-only requests take updateSheetStatusImmediately: sheet.status writing → updated and
   confirmation.status updating → updated; a text reply is sent. Failures set failed.
5. Other requests send a card via sendSheetUpdateCard. Quick picks use updateSheetUpdateDraft;
   Confirm uses confirmSheetUpdate, writes the same row with updateTask, attempts a PIC DM,
   and rewrites the card. Statuses include awaiting_update_confirmation, writing, updated,
   sent, and failed. Card/notification errors after the row update are recorded in
   confirmation.error without changing the successful Sheet update.
6. PIC changes are explicitly unsupported and return a Phase 2 response.

Creator is stored as a lowercase email in column I and is carried through whole-row updates.
The live sheet's `Creator` header in I1 must be added manually. Card-confirmed Creator edits
notify the PIC by employee code; if that code is unknown, the update is saved and the notification
error is recorded instead of messaging the Creator.

## 7. Google service-account Sheets access

1. GoogleServiceAccountTokenProvider loads the key at GOOGLE_SERVICE_ACCOUNT_KEY_PATH. Missing
   or malformed keys leave the integration unconfigured without preventing server startup.
2. When Sheets access is needed, the provider signs a short-lived RS256 JWT with the
   spreadsheets scope and exchanges it at the configured token_uri (or Google's default).
   The access token is cached in memory until 60 seconds before expiry, and concurrent refreshes
   share one token request.
3. GoogleSheetsClient uses the service account for append, update, and lookup operations. It
   serializes row writes with appendQueue, preserving the A:I row contract and ID allocation.
4. GET /api/google/status checks spreadsheet metadata to confirm access and caches the result for
   60 seconds. A 403 prompts the operator to share the Sheet with the service-account email as
   Editor; a 404 prompts them to check the spreadsheet ID and sharing.
5. The old Sheets connect/disconnect routes return 404. Google OAuth is used only by dashboard
   sign-in, with `openid email` scopes.

## 8. Allowlisted Google login and dashboard access

1. `/login` immediately continues to `/auth/login` unless an error or logout message is present.
   `/auth/login` first redirects to the origin of `GOOGLE_OAUTH_REDIRECT_URI` when its Host differs.
   If a public request would be redirected to a loopback callback, it returns the local
   `/login?error=config` page instead.
   It signs a ten-minute state with the persistent session secret, binds it to the
   `alpha_oauth_state` HttpOnly/SameSite cookie on `/auth`, and redirects to Google with
   `openid email` scopes and `prompt=select_account`. It requests neither offline access nor consent.
2. `GET /auth/google/callback` verifies the state signature and expiry, then requires the query
   state and cookie state to match. It exchanges the code, reads userinfo, requires verified email
   (`true` or `"true"`), and checks the email in `.auth/allowlist.json`. State survives a server
   restart when the session secret remains stable.
3. A successful allowlisted login sets a signed `alpha_session` cookie and redirects to `/`.
   Failure redirects to `/login?error=<code>` with one of `config`, `cancelled`, `state`, `cookie`,
   `token`, `userinfo`, `unverified`, or `forbidden`, without including an email or token.
   `POST /auth/logout` requires a session and same-origin request, clears the cookie, and returns
   JSON; the dashboard then opens `/login?loggedout=1`.
4. The session payload stores email and timestamps, not role. Every protected request verifies
   the HMAC and looks up the email's current owner/viewer role. A removed email loses access and
   an owner downgraded to viewer immediately loses owner-only actions. Sessions renew when less
   than half their configured lifetime remains.
5. `GET /`, dashboard static files, and viewer API routes require owner or viewer. Unauthenticated
   browser HTML navigation redirects to `/login`; API requests return 401. Viewers receive 403
   for `DELETE /api/messages` and `POST /api/test-message`; owners may use both.
6. `AUTH_DISABLED=true` maps protected requests to `local@dev` with owner role and is accepted
   only for loopback hosts. SeaTalk webhook aliases remain public and do not use dashboard
   cookies. An empty signing secret accepts unsigned webhook requests, so a non-loopback bind
   requires `TASKS_SEATALK_SIGNING_SECRET` at startup.

## 9. Dashboard and SSE

1. GET /api/stream calls handleStream, registers the response in clients, and immediately sends
   a snapshot packet containing messages after the session/role check.
2. addMessage broadcasts message packets. updateProcessing broadcasts processing packets with
   record id and processing state. DELETE /api/messages broadcasts clear.
3. public/app.js first calls `/api/me`, displays the email and role, and hides owner controls for
   viewers. It handles snapshot by replacing state.messages; message prepends/caps at 100 per bot;
   processing replaces the matching record's processing object; clear empties the display.
4. The server checks session expiry and allowlist membership every 60 seconds while SSE is open,
   ending the stream when access is revoked. On stream error the dashboard calls `/api/me` before
   reconnecting; any API 401 redirects it to `/login`.

## 10. On-demand deadline reminders and DONE

1. Any chat sender may send `@Duck_Test Các task sau cần remind: 2, 3, 4`.
   `processTask` intercepts the command before quote handling, update intent, extraction, or
   draft creation. Thread replies require a verified bot mention. Matching ignores Vietnamese
   diacritics and permits leading mentions, optional `#` IDs, spaces, commas and semicolons.
   Multiword display names (such as `@Duck Tasks`) are removed using verified leading
   `mentioned_list` positions and names from the callback, before matching the command.
   Single-word mentions remain supported without metadata; arbitrary prose prefixes are rejected.
   IDs are positive safe integers, deduplicated in order and capped at 50; an empty or invalid
   list falls through to the existing message flow.
2. `handleTaskReminder` requires configured/authorized Sheets and configured SeaTalk, then
   reads each ID sequentially. Missing rows, missing PIC emails/codes, and DONE/NOT DO rows
   are skipped. A lookup or DM failure is recorded per ID and processing continues.
   The reminder reads Sheets even when Sheet writes are disabled.
3. The server resolves the PIC employee code from in-memory task state first, then through
   `SeaTalkClient.getEmployeeCodeByEmail`. Each task produces a separate private interactive
   card, even when several tasks share one PIC. Returned message IDs are remembered for quotes.
   The originating chat/thread gets one Vietnamese sent/skipped/failed summary.
4. The card shows task, deadline, progress (Sheet status), and a deadline comparison by calendar
   days in Asia/Ho_Chi_Minh. See `src/deadline-status.js`, re-exported from `task-reminder.js`.
   `skipSheet` demo requests only record parsed IDs; they read nothing and send nothing.
5. `task:done:<sheetTaskId>` dispatches to `markTaskDone` and `handleTaskDone`. Sheet writes must
   be enabled, Sheets configured/authorized, and the clicker's email must match the current row's
   PIC email. Creator identity alone grants no DONE-button permission. State is re-read from
   Sheets, so this works after restart. Per-ID promise chains serialize concurrent clicks.
6. An already-DONE row is not written; its clicked card is refreshed and a notice is sent.
   Otherwise `updateTaskIfStatus` compares the current status, sets F to DONE and refreshes H,
   preserving A–I. On a comparison miss the handler re-reads and reports the current state.
   This is a process-local write guard, not a distributed transaction against external editors.
7. Successful DONE replaces the clicked reminder card with `✅ Đã hoàn thành`, without buttons.
   Card-update failure falls back to a text DM and records the notification error while retaining
   successful Sheet processing status. Processing patches continue through the existing SSE flow.

## Confirmation button-value grammar

parseConfirmationButtonValue accepts these shapes. Values not emitted by the current card
builder can still parse if their shape is valid; handlers may validate them further.

| Value shape | Parsed action | Handler / use |
|---|---|---|
| task:confirm:<draftId> | confirm | confirmTask |
| task:confirmed:<draftId> | confirmed | Display-only completed card; no callback handler |
| task:ack:<sheetTaskId> | task_ack | acknowledgeTask; reads and updates the PIC's Sheet row |
| task:done:<sheetTaskId> | task_done | markTaskDone; PIC-only Sheet status DONE and reminder-card replacement |
| task:priority:<draftId>:P0\|P1\|P2 | priority | updateDraftFieldAndRedraw |
| task:deadline:<draftId>:<value> | deadline | updateDraftFieldAndRedraw; resolveDeadlineQuickPick accepts today, tomorrow, weekend, +7d |
| task:clarify:<clarifyId>:new | clarify_new | handleClarification |
| task:clarify:<clarifyId>:target:<digits> | clarify_target | handleClarification using thread shortId |
| task:sheet-update:confirm:<updateId> | sheet_update_confirm | confirmSheetUpdate |
| task:sheet-update:updated:<updateId> | sheet_update_updated | Display-only completed card; no callback handler |
| task:sheet-update:priority:<updateId>:P0\|P1\|P2 | sheet_update_priority | updateSheetUpdateDraft |
| task:sheet-update:deadline:<updateId>:<value> | sheet_update_deadline | updateSheetUpdateDraft; quick-pick value is resolved by resolveDeadlineQuickPick |

Task deadlines are stored and displayed as MM/DD/YYYY; Vietnamese chat input remains day-first.


## Feedback Collection

1. SeaTalk sends a group mention or subscriber DM to `/feedback/callback` (alias
   `/webhook/seatalk-feedback`). The feedback app and spreadsheet must be configured;
   otherwise the callback returns 503 without affecting task routes. Verification events
   echo event as before; other requests validate the feedback signing secret.
2. addMessage tags and deduplicates `(bot, id)`. Only the group mention and two supported
   subscriber-message event names enter feedback-flow. Thread replies and generic events
   remain visible but do not produce drafts.
3. The extractor strips verified leading mentions, preserves the report, suggests Category
   and Type, and collects text HTTP(S) URLs. Empty text gets a Vietnamese content request
   and no card. Unknown Category falls back to OTHER; Type falls back to IMPROVEMENT.
4. A new independent draft receives an interactive card in the source conversation. Category
   is informational. BUG / IMPROVEMENT / FEATURE REQUEST buttons mark the current choice;
   Xác nhận confirms it. Only the original sender can act; missing identity is rejected.
5. Type clicks queue a redraw. Confirm checks sender email, the write flag, Sheet configuration
   and authorization. Gates report failed (missing email), paused, not_configured or auth_required.
   Append failures report failed. No task session, clarification, chat revision, reminders,
   assignment DM, acknowledgement or DONE behavior is invoked.
6. Confirm queues one A2:J read to derive max(No)+1 and compare descriptions, then appends A:J; Priority=P2 and Status=OPEN.
   Only the new row gets a duplicate Note (up to three No values); no match leaves J empty.
   Duplicates never prevent writing. The completed card and dashboard show the matching No values.
   State becomes written before replacing the card with a button-free card showing No.
   Concurrent/repeated clicks cannot append again within this process.
7. `/api/feedback/test-message` is owner-only and extracts a preview without card, draft or
   Sheet read or write. `/api/feedback/google/status` is readable by owner/viewer and adds botEnabled
   to the familiar status shape. Existing `/api/google/status` stays unchanged.

| Value | Action |
|---|---|
| fb:confirm:<draftId> | Confirm the original sender's feedback |
| fb:confirmed:<draftId> | Accepted display-only grammar; never initiates a write |
| fb:type:<draftId>:BUG | Select BUG and redraw |
| fb:type:<draftId>:IMPROVEMENT | Select IMPROVEMENT and redraw |
| fb:type:<draftId>:FEATURE_REQUEST | Select FEATURE REQUEST and redraw |

`feedback-routing.js` parses only these values; the task callback grammar is unchanged.
Dashboard tabs use #tasks / #feedback, remember the selected tab locally, and filter metrics,
feed, table, callback URL and Sheets status by bot. Clearing history clears both tabs.

Reminder Sheet reads use month-first `mm/dd` in the current Vietnam year, matching `mm/dd/yyyy`; ISO `yyyy-mm-dd` remains supported. Chat extraction input remains day-first.

Tasks configuration uses `TASKS_SEATALK_*` / `TASKS_GOOGLE_SHEETS_*`; `TASK_EXTRACTOR` stays unchanged. Feedback uses its own `FEEDBACK_*` credentials, optional `FEEDBACK_SEATALK_ACCESS_TOKEN`, and `FEEDBACK_GOOGLE_SHEETS_RANGE` (default `A:J`). Legacy Tasks names remain accepted only through `src/env-names.js` with one names-only warning; new names take precedence and ZIPs emit only new names. Shared provider, service-account, OAuth/auth and `SEATALK_API_BASE_URL` settings remain unprefixed. See `docs/integrations-and-config.md` for the migration table.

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

## GitHub PR alerts

    owner registers owner/name on the dashboard GitHub PR tab
      -> configured GitHubRepos Sheet (A:E); atomic local file only without a Sheet
    repo admin adds a GitHub webhook: Payload URL /webhook/github, application/json,
      Secret = GITHUB_WEBHOOK_SECRET, event "Pull requests"
    GitHub POST /webhook/github
      -> 503 without secret; 415 unless application/json; 401 unless X-Hub-Signature-256
         is HMAC-SHA256(secret, raw body); 400 on invalid JSON
      -> X-GitHub-Delivery dedupe (last 1000); a redelivery returns status duplicate
      -> unregistered repo: 202, console log only, never shown on the dashboard
      -> ping: records "Webhook gần nhất" for the repo
      -> pull_request opened / reopened / synchronize: PR_OPENED / PR_REOPENED / PR_UPDATED
         other actions and events: recorded as ignored
      -> alert ID sha1(repo|number|type|headSha) dedupe (last 2000)
      -> HTTP 200 is sent first; then the dedicated GitHub SeaTalkClient.sendGroupChat posts an
         interactive card to the effective website/env group
      -> SSE github_event / github_event_update packets; the GitHub PR tab shows alert status

Webhook mode uses the webhook payload directly and needs no GitHub API token. `synchronize` payloads carry `before`/`after`
but no commit list; the card shows both short SHAs and a compare button.
A failed send keeps a retry entry and permits manual Redeliver subject to the same backoff.
Unconfigured sends are consumed without a backlog. Missing webhook deliveries (GitHub outage,
server down) are not backfilled. Viewers see the tab read-only; owners register/remove repos and
can send a sample alert to check the group. The dedicated GitHub bot app must be a member of the group. Its credentials are
GITHUB_SEATALK_APP_ID + GITHUB_SEATALK_APP_SECRET, or GITHUB_SEATALK_ACCESS_TOKEN.
There is no Tasks credential fallback and no inbound SeaTalk callback for this bot.


### Outbound polling

GITHUB_TOKEN independently enables src/github-poller.js. Server startup reports webhook, polling,
both, or disabled. Owner registration first GETs /repos/owner/name and stores the canonical
full_name. GITHUB_WATCH_REPOS seeds merge with stored registrations and cannot be deleted through
the dashboard. All alerts still use the dedicated GitHub bot and effective website/env SeaTalk group.

After about 10 seconds the injected scheduler runs a cycle; later cycles wait the clamped 30–3600
second interval (default 30). Repositories run sequentially. An overlapping cycle
returns immediately; one repo failure leaves the others eligible. SIGINT and SIGTERM stop future polling and alert retry scheduling.
Each request uses a 15-second timeout. Open PR listing reads at most three pages of 100, follows
same-API Link next URLs, and conditionally GETs page one with its ETag. A 304 skips further work.
A fourth page marks the repo truncated; unseen cached PRs are retained until a complete listing.

A repo's first successful listing is a silent baseline, including drafts. Later unseen numbers
produce PR_OPENED; changed heads produce PR_UPDATED with beforeSha. Closed/merged numbers disappear
from a complete listing and are deleted; reopening can therefore produce PR_OPENED again. Removing
and registering a repo again clears its old baseline. Compare old...new supplies commits: ahead is
a normal push; diverged, behind or missing old SHA marks a force push. For compare 404 the poller
reads up to 100 PR commits as fallback. It retains at most the last 20 fetched commits, marks
truncation, and prints at most five short SHA/message lines plus the remaining count.

Both detectors share in-flight delivery, retry entries and a bounded completed alert-ID cache.
Each pending alert keeps one event, updating attempts/lastAttemptAt/nextAttemptAt. Retry delays
are 30 seconds, 1 minute, 2 minutes, 5 minutes, then 10 minutes. At 20 attempts or 24 hours,
the event becomes given_up ("Bỏ qua sau nhiều lần gửi lỗi") and advances the stored head.
An injected watcher timer also retries webhook-only failures. Completion advances heads without
waiting for another GitHub poll; older completions cannot roll back a newer head. Pending alerts
reuse their stored commit details instead of repeating compare requests on each listing.
While sending is unconfigured, polling still baselines/advances but performs no compares and
queues no events/backlog. The dashboard shows "Chưa cấu hình gửi alert". Removing a repo cancels
its retries. Safe failures include only numeric SeaTalk HTTP/code or a connection failure label.
State persists after changes in Sheets (atomically in file fallback). A crash after sending but
before persisting may send again after restart: delivery is at least once. Retry queues and
dedupe are process-local, not a durable delivery ledger.

401 stops polling until restart. A rate-limited 403/429 with remaining zero or Retry-After pauses
all repos until the later reset/retry deadline plus five seconds. Other access/network/5xx/timeout
errors remain per repo and retry on the next cycle. An unreadable or malformed state file blocks
polling and is never overwritten; repair or deliberately restore it to resume. The dashboard shows
mode health, baseline status, last poll/error, truncation, next cycle and API pause.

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

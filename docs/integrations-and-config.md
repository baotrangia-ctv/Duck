# Integrations and configuration

## Environment variables

Defaults below distinguish the runtime fallback from the value prefilled in .env.example.
“Required” describes when the integration can operate, not whether the server can start.

| Group | Variable | Runtime default / example | Required? | Used by / effect |
|---|---|---|---|---|
| Server | PORT | 3030 | No | server.js listen port |
| Server | HOST | 0.0.0.0 | No | Bind address |
| SeaTalk | TASKS_SEATALK_SIGNING_SECRET | empty | Required off loopback | Enables callback Signature validation; empty accepts unsigned webhooks |
| SeaTalk | TASKS_SEATALK_APP_ID | empty | With app secret, unless access token supplied | SeaTalk app credentials |
| SeaTalk | TASKS_SEATALK_APP_SECRET | empty | With app ID, unless access token supplied | Requests app access token |
| SeaTalk | TASKS_SEATALK_ACCESS_TOKEN | empty | Alternative credential | Pre-issued token; avoids app-token request |
| SeaTalk | SEATALK_API_BASE_URL | https://openapi.seatalk.io | No | SeaTalkClient base URL |
| Chatflow | CHATFLOW_API_URL | empty | For Chatflow | First auto provider when paired with token |
| Chatflow | CHATFLOW_API_TOKEN | empty | For Chatflow | Bearer token for extraction request |
| Extractor | TASK_EXTRACTOR | auto | No | auto, chatflow, compass, or rules |
| Extractor | HOLIDAY_DATES | empty | No | Non-working dates for week-deadline parsing |
| Compass | COMPASS_BASE_URL | https://compass.llm.shopee.io/compass-api/v1 | For Compass | Base URL; code appends /chat/completions |
| Compass | COMPASS_API_KEY | empty | For Compass | Bearer token |
| Compass | COMPASS_MODEL | compass-max | No | Model passed to Compass |
| Google | TASKS_GOOGLE_SHEETS_SPREADSHEET_ID | empty | For Sheets | Spreadsheet ID or full spreadsheet URL |
| Google | TASKS_GOOGLE_SHEETS_SHEET_NAME | Sheet1 | No | Tab name used for reads and writes |
| Google | TASKS_GOOGLE_SHEETS_RANGE | A:I | No | Nine-column write range |
| Google | GOOGLE_SERVICE_ACCOUNT_KEY_PATH | .auth/google-service-account.json | For Sheets | Resolved relative to repo root; service-account JSON key |
| Google | GOOGLE_OAUTH_CLIENT_ID | empty | For login | Google web OAuth client ID |
| Google | GOOGLE_OAUTH_CLIENT_SECRET | empty | For login | Google web OAuth client secret |
| Google | GOOGLE_OAUTH_REDIRECT_URI | http://localhost:3030/auth/google/callback; code uses current PORT when unset | For login | Must match provider redirect configuration |
| Google | TASKS_GOOGLE_SHEETS_WRITE_ENABLED | false | To write | Only the case-insensitive string true enables writes |
| Auth | AUTH_ALLOWLIST_PATH | .auth/allowlist.json | For dashboard access | Resolved relative to repo root; owner/viewer email lists |
| Auth | AUTH_SESSION_SECRET | unset | No | HMAC key; if unset, a random key is persisted at .auth/session-secret |
| Auth | AUTH_SESSION_TTL_DAYS | 30 | No | Sliding session lifetime |
| Auth | AUTH_DISABLED | false | No | Only exact `true` disables auth; loopback HOST required |
| Feedback | FEEDBACK_SEATALK_APP_ID | empty | Optional group | Separate feedback app/Sheet; shared service account |
| Feedback | FEEDBACK_SEATALK_APP_SECRET | empty | Optional group | Separate feedback app/Sheet; shared service account |
| Feedback | FEEDBACK_SEATALK_ACCESS_TOKEN | empty | Alternative to app ID/secret | Pre-issued token for Feedback only |
| Feedback | FEEDBACK_SEATALK_SIGNING_SECRET | empty | Optional group | Separate feedback app/Sheet; shared service account |
| Feedback | FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID | empty | Optional group | Separate feedback app/Sheet; shared service account |
| Feedback | FEEDBACK_GOOGLE_SHEETS_RANGE | A:J | No | Feedback ten-column write range; explicit overrides remain supported |
| Feedback | FEEDBACK_GOOGLE_SHEETS_SHEET_NAME | Sheet1 | Optional group | Separate feedback app/Sheet; shared service account |
| Feedback | FEEDBACK_GOOGLE_SHEETS_WRITE_ENABLED | false | Optional group | Separate feedback app/Sheet; shared service account |
| Feedback | FEEDBACK_EXTRACTOR | rules | Optional group | Separate feedback app/Sheet; shared service account |
| GitHub | GITHUB_SEATALK_APP_ID | empty | With app secret, unless GitHub access token supplied | Dedicated outbound GitHub PR app; never falls back to Tasks |
| GitHub | GITHUB_SEATALK_APP_SECRET | empty | With app ID, unless GitHub access token supplied | Requests the GitHub app access token |
| GitHub | GITHUB_SEATALK_ACCESS_TOKEN | empty | Alternative GitHub credential | Pre-issued token for GitHub PR only |
| GitHub | GITHUB_WEBHOOK_SECRET | empty | For webhook mode | HMAC secret entered in each GitHub webhook; empty makes /webhook/github return 503 |
| GitHub | GITHUB_ALERT_SEATALK_GROUP_ID | empty | No | Fallback when no website group setting exists; the dedicated GitHub PR bot must be a member |
| GitHub | GITHUB_REPOS_SPREADSHEET_ID | TASKS_GOOGLE_SHEETS_SPREADSHEET_ID | For durable registry | Dedicated A:E tab using the shared service account; no Tasks/Feedback write flag |
| GitHub | GITHUB_REPOS_SHEET_NAME | GitHubRepos | No | Create manually with Repo, Added By, Added At, PR Heads, Last Poll At headers |
| GitHub | GITHUB_SETTINGS_SHEET_NAME | GitHubSettings | No | Manually create Key, Value, Updated By, Updated At headers (A:D) in the registry spreadsheet |
| GitHub | GITHUB_REPOS_PATH | .data/github-repos.json | No | Local fallback only without a configured Sheet; resolved relative to repo root |
| GitHub | GITHUB_TOKEN | empty | For polling mode | GitHub PAT; enables outbound polling independently of webhook mode; never exposed through status/events |
| GitHub | GITHUB_POLL_INTERVAL_SECONDS | 30 | No | Clamped to 30–3600 seconds; first cycle after about 10 seconds |
| GitHub | GITHUB_POLL_STATE_PATH | .data/github-poll-state.json | No | Local fallback only without a configured Sheet; preserve across local redeploys |
| GitHub | GITHUB_API_BASE_URL | https://api.github.com | No | REST API base, including Enterprise prefix such as https://host/api/v3; pagination stays within this prefix |
| GitHub | GITHUB_WATCH_REPOS | empty | No | Comma-separated owner/name seeds merged with registry; dashboard cannot remove them |

## Environment maintenance and deployment profiles

`.env.example` is the minimal deployment profile: ten fields for rules extraction, SeaTalk,
dashboard OAuth and Sheets. It uses the public OAuth callback; local dashboard development
requires separately registering/setting the localhost callback. File locations, HOST/PORT,
A:I range and session lifetime use runtime/packager defaults. Required `.auth` files are
prepared separately; copying only `.env.example` is not sufficient for deployment.

The table above is the complete supported runtime inventory, including advanced overrides
that do not belong in the minimal example. A variable is not obsolete merely because
it is empty or unused by the currently selected extractor. `CHATFLOW_*`, `COMPASS_*`, holiday
configuration, auth lifetime/path overrides and SeaTalk's pre-issued-token alternative remain
supported. App ID/Secret is preferred for token refresh; the deploy packager omits a pre-issued
token when that pair is available.

`GOOGLE_OAUTH_TOKEN_PATH` is retired: Sheets now use a service-account key and dashboard login
does not persist OAuth tokens. It is not read by the runtime and should be removed from local
`.env`; do not rename it into a service-account path or delete `.oauth/` files as part of cleanup.
For new-device credential sources and missing-file recovery, use the
[setup reference](../.agents/skills/deploy-duck/references/new-device.md) and its offline helper.
`.oauth/` is not a dependency and must not be recreated for a migration.

For future ZIP deploys use the [project deployment skill](../.agents/skills/deploy-duck/SKILL.md).
Its offline PowerShell packager validates all required integration inputs before creating a ZIP,
maps only the selected credential files into `.auth/`, and includes only provider credentials
for the explicitly chosen extractor. It overrides the public callback/HOST/platform port in
the ZIP without changing local development settings. Build it only within authorized credential
handling scope; it makes no network calls and does not deploy. Keep the output outside Git and
delete it after upload. An uploaded archive must never be a public download artifact.

## HTTP endpoints

Dashboard and API routes require a signed session for an account in the current allowlist.
SeaTalk callback signatures are checked only when TASKS_SEATALK_SIGNING_SECRET is configured; webhook
routes remain public and do not use session cookies. Responses send no CORS headers. Mutating
non-webhook requests with an Origin header must match the Host header. OPTIONS returns 204 with
no CORS headers.

| Method | Path | Purpose | Auth |
|---|---|---|---|
| GET | / | Serve dashboard index | Owner or viewer session |
| GET | /<static path> | Serve a file from public/ | Owner or viewer session |
| GET | /login, /login.html | Serve public login page; auto-start unless error or loggedout=1 | Public |
| POST | /feedback/callback, /webhook/seatalk-feedback | Feedback webhook; 503 until app/Sheet configured | Public, feedback signature |
| GET | /api/feedback/google/status | Feedback Sheet status, writeEnabled and botEnabled | Owner or viewer session |
| POST | /api/feedback/test-message | Feedback extraction preview; no card or write | Owner session |
| POST | /callback | SeaTalk callback | Public; optional Signature header check |
| POST | /seatalk/callback | Callback alias | Public; optional Signature header check |
| POST | /webhook/seatalk | Callback alias | Public; optional Signature header check |
| POST | /webhook/github | GitHub pull_request/ping webhook; alerts the SeaTalk group | Public; required X-Hub-Signature-256 |
| GET | /api/github | GitHub alert configuration, registered repos and recent events | Owner or viewer session |
| POST, DELETE | /api/github/repos | Register/remove a repo; polling checks access and saves canonical full_name; seeds reject DELETE with 400; JSON body `{ "repo": "owner/name" }` | Owner session; same-origin |
| PUT | /api/github/settings | Save `{ "groupId": "..." }`; empty clears website override and uses env fallback | Owner session; same-origin |
| POST | /api/github/test-alert | Send a sample PR alert to the configured group | Owner session; same-origin |
| GET | /healthz | Liveness response | Public |
| GET | /auth/login | Redirect to configured callback origin if Host differs, then start Google sign-in | Public |
| GET | /auth/google/callback | Complete Google sign-in | Public; signed ten-minute state and matching cookie |
| POST | /auth/logout | Clear current session | Owner or viewer session; same-origin |
| GET | /api/me | Current account and role | Owner or viewer session |
| GET | /api/health | Runtime and integration status | Owner or viewer session |
| GET | /api/messages | Current in-memory events | Owner or viewer session |
| GET | /api/stream | Dashboard SSE snapshot and updates | Owner or viewer session; rechecked every 60 s |
| GET | /api/google/status | Service-account and Sheet-access status | Owner or viewer session |
| DELETE | /api/messages | Clear in-memory event list and broadcast clear | Owner session |
| POST | /api/test-message | Create local sample and run extraction with skipSheet | Owner session |
| OPTIONS | * | Empty 204 response | Public |

The default bind is 0.0.0.0. A non-loopback bind requires a nonempty SeaTalk signing secret,
because dashboard authentication does not protect webhook routes. `AUTH_DISABLED=true` is
refused on non-loopback hosts.

## SeaTalk Open Platform

SeaTalkClient uses these POST endpoints:

| Path | Use |
|---|---|
| /auth/app_access_token | Obtain an app token from app_id/app_secret |
| /messaging/v2/single_chat | Send a direct message to an employee_code |
| /messaging/v2/group_chat | Send a group message; thread_id is attached when present |
| /messaging/v2/update | Replace an existing interactive message by message_id |
| /contacts/v2/get_employee_code_with_email | Resolve PIC emails for reminders; requires Get Employee Code with Email permission |

The app token is cached in SeaTalkClient until near its expiration; a supplied access token
is treated as non-expiring in this process. src/seatalk.js builds interactive_message cards,
plain-text assignment notices, and quick-pick values.

Deadline reminders resolve PIC employee codes from in-memory tasks first, then the contacts
lookup. The [official API](https://open.seatalk.io/docs/get-employee-code-with-email)
specifies POST with `{ "emails": [email] }` and an `employees` array containing per-entry
`code`, `email`, `employee_code` and `employee_status`. `getEmployeeCodeByEmail` matches
the email, ignores per-entry errors and terminated/not-found employees, and prefers a unique
in-position identity. If none is in position, only a unique pending/leaving identity is used;
ambiguous current identities are skipped. Only positive matches are cached in a process-local
Map; misses and errors can be retried.

Enable **Get Employee Code with Email** in the bot's Scopes & Permissions. This API is listed
as **No Limit** and does not require administrator approval in the current console; enabling
it still grants app access to employee-code lookup and requires owner authorization.
HTTP 200 can contain an API failure: code 103 / `app permission denied` means the app lacks
the API permission. Sending DMs separately requires **Send Message to Bot User** and remains
limited by the app's Service Scope. Permission to look up a PIC does not itself permit DM delivery.

Reminder cards use the additive callback `task:done:<sheetTaskId>`; existing callback values
remain valid. Any sender may request reminders; only the current Sheet PIC email may click DONE.
Reminder reads do not require `TASKS_GOOGLE_SHEETS_WRITE_ENABLED`, but DONE writes do.
Each task gets a separate private card; one summary goes back to the source chat/thread.

The README claims group chats cannot accept interactive_message and describes a DM card plus
thread text. Current sendConfirmationCard passes buildConfirmationMessage to sendReply using
the source target; group targets use /messaging/v2/group_chat. A source test explicitly checks
an interactive confirmation in the source group thread. Verify platform behavior against the
deployed SeaTalk app before relying on the README flow; see [gotchas](gotchas.md).

## Google Sheets

| Column | Value | Notes |
|---|---|---|
| A | ID | Numeric max(ID)+1 |
| B | Task | Task content |
| C | PIC | Email |
| D | Deadline | MM/DD/YYYY |
| E | Priority | P0/P1/P2 |
| F | Status | TODO, IN PROGRESS, DONE, or NOT DO; new tasks default to TODO |
| G | CreatedAt | ISO timestamp |
| H | UpdatedAt | ISO timestamp; defaults to CreatedAt |
| I | Creator | Lowercase email of the task creator; may be empty when SeaTalk supplies no email |

Add the `Creator` header manually in cell I1 of the live sheet. The application does not write
or alter the header row. The client reads task rows from A2:I (header assumed on row 1), and IDs
from A2:A. Appends and updates use valueInputOption=USER_ENTERED. appendQueue serializes reads/writes in one
GoogleSheetsClient instance; it is not a distributed lock for multiple server instances.

Task deadlines are sent as JSON numeric date serials (days since 1899-12-30), rather than
locale-parsed date strings. JSON numbers remain numbers under USER_ENTERED; other A–I fields
keep their existing input behavior. After every append or row update, a batchUpdate repeatCell
sets only that row's D number format to DATE with pattern `MM/dd/yyyy`. The append response's
updatedRange identifies the actual tab and row; sheet IDs are cached by tab title. Both calls
remain inside the write queue. This keeps real dates available for Sheet sorting, formulas and
filters, unlike literal text. It costs a formatting request per write and a metadata lookup on
the first write to a tab. If formatting fails after the values request succeeds, the operation
reports failure although the row already exists; inspect the Sheet before retrying an append
to avoid a duplicate. A later row update reapplies the format.

The old USER_ENTERED string writes depended on the Sheet locale, and inserted rows could show
a bare serial when they lacked a date format. For owner setup/migration, select column D and
set Format > Number > Custom date and time to `MM/dd/yyyy`. In File > Settings, use a
month-first locale such as United States if entering `MM/DD/YYYY` dates manually. The bot's
numeric writes and explicit format work independently of locale; manual ambiguous dates still
follow that locale. Review existing day-first text and wrongly parsed dates manually before
converting them; formatting cannot recover their intended month/day.
Incomplete or invalid bot-written deadlines are apostrophe-prefixed literal text, preserving
their visible value without locale parsing (including legacy no-year `mm/dd` deadlines).

Reads normalize whole-day, five-digit serials in 2000–2099 (including numeric `46346` and text
`"46346"`) to `MM/DD/YYYY` before cards, reminders and updates consume them. Valid existing
`MM/DD/YYYY` and ISO date text remain readable. On the next row update, a recovered deadline
is written as a numeric date and D receives the explicit format, healing the stored cell.
There is no automatic bulk rewrite of old rows; formatting column D immediately fixes numeric
date cells, while serials stored as text are healed by a bot update. Unrecognized values remain
unchanged on read and may still produce `Chưa xác định Deadline` in reminders.

For written tasks, the PIC or the Creator may edit Priority, Deadline, and Status. The Sheet
row's Creator value is authoritative for ID-based and card updates; an empty Creator cell leaves
edit permission with the PIC only. A Creator's card-confirmation DM is routed to the PIC.

New tasks remain TODO after the PIC receives their assignment card. Only the PIC email stored in
column C may acknowledge the card; the Creator cannot acknowledge unless they are also the PIC.
Acknowledgement re-reads the row and changes TODO to IN PROGRESS, refreshing UpdatedAt. Repeated
clicks and rows already in IN PROGRESS, DONE, or NOT DO do not change the Sheet row.

The reminder DONE button changes the current row status to DONE and refreshes UpdatedAt using
`updateTaskIfStatus`. Repeated DONE clicks do not write. The A–I contract is unchanged.
Reminder deadlines accept strict `mm/dd/yyyy`, `yyyy-mm-dd`, or `mm/dd` (current Vietnam year).
Calendar dates are compared in Asia/Ho_Chi_Minh; invalid/empty dates show
`Chưa xác định Deadline` without failing delivery. DONE/NOT DO rows are skipped when sending
new reminders. Repeated reminder commands intentionally send new cards; no schedule is installed.

GoogleSheetsClient obtains access tokens from the service-account JWT bearer grant, using only
the spreadsheets scope. The key file defaults to `.auth/google-service-account.json`; keep it
private and out of Git. The service-account `client_email` must be shared on the spreadsheet
with Editor access. `/api/google/status` checks access with a lightweight spreadsheet metadata
request and caches the result for 60 seconds. A 403 returns a share instruction; a 404 asks the
operator to check the spreadsheet ID and sharing. Writes remain disabled unless
TASKS_GOOGLE_SHEETS_WRITE_ENABLED=true. The GOOGLE_OAUTH_* variables below are used only for dashboard login.

## Dashboard login

For the Demo System deployment, set `GOOGLE_OAUTH_REDIRECT_URI` to
`https://craftland-duck.demo.ved.com.vn/auth/google/callback` and register that exact URI
in the Web OAuth client's Authorized redirect URIs. The localhost default is for local
development only. Public requests with a loopback callback return `/login?error=config`
instead of redirecting the visitor to localhost. OAuth client ID/secret and the allowlist
must still be provisioned separately; correcting the callback alone does not enable login.

Google OAuth is used only for sign-in with `openid email` scopes; it does not grant Sheets API
access. Configure the Web OAuth client ID/secret and callback URI, then maintain
`.auth/allowlist.json` with `{ "owners": ["..."], "viewers": ["..."] }`. The role is looked
up on every request, so edits take effect without restart. Missing or malformed allowlists deny
access; after a valid load, an invalid edit keeps the last valid list until a valid replacement
is saved. The signed session cookie contains email and timestamps, not role. It renews when less
than half its lifetime remains. HTTPS redirect URIs add the Secure cookie flag.

Opening `/login` continues to Google automatically and requests account selection. Errors and
logout keep the login page visible with a manual retry button. OAuth state is signed with the
persistent session secret and bound to an HttpOnly `/auth` cookie. Open the app on the same host
and port as `GOOGLE_OAUTH_REDIRECT_URI`; `/auth/login` redirects to that origin if needed.
Startup warns when the OAuth client ID or secret is missing (except with `AUTH_DISABLED=true`).
The `Google login:` log line has the error code and safe provider detail.

| `/login?error=` | Cause to check |
|---|---|
| `config` | Missing OAuth client ID, client secret, or redirect URI |
| `cancelled` | Google returned an OAuth error or the user cancelled |
| `state` | Missing, expired, or invalid signed state; check persistent session secret |
| `cookie` | OAuth state cookie missing or different; check browser cookies and callback host |
| `token` | Token exchange failed; check OAuth client credentials and authorized redirect URI |
| `userinfo` | Google userinfo request failed or returned invalid JSON |
| `unverified` | Google email is missing or unverified |
| `forbidden` | Verified email is absent from the allowlist |

`AUTH_DISABLED=true` provides a local owner identity (`local@dev`) only when HOST is
`127.0.0.1`, `localhost`, or `::1`. If AUTH_SESSION_SECRET is unset, the server writes a random
32-byte key to `.auth/session-secret` with mode 0600 so cookies remain valid after restarts.

Feedback is disabled with incomplete app/Sheet configuration. When any FEEDBACK_* value is selected for packaging, supply a signing secret and spreadsheet ID plus app ID/secret or a Feedback pre-issued token. Public runtime refuses an enabled feedback bot without its signing secret.


## Feedback Sheet and configuration

Use a separate SeaTalk app and spreadsheet for Feedback Collection. The service-account token
provider is shared; dashboard Google OAuth credentials do not authorize Sheet writes.
`FEEDBACK_EXTRACTOR=rules` is the default; `chatflow`, `compass` and `auto` use the existing
CHATFLOW_* / COMPASS_* settings. Unavailable providers or malformed output fall back to rules.
All feedback example values are commented and empty. The sheet name defaults to Sheet1 and
writes default to false. A spreadsheet ID plus app ID/secret or a pre-issued token enables the runtime feature;
public binding additionally requires its signing secret. Incomplete configuration disables
only feedback and logs a configuration-incomplete line. Packaging is stricter: selecting
any feedback variable requires the signing secret and spreadsheet ID plus app ID/secret or a Feedback pre-issued token together.

Manually create A1:J1 (the app never writes headers):

| Column | Header | Value |
|---|---|---|
| A | No | max(A)+1, under the feedback client's append queue |
| B | Name | Lowercase sender email; missing email blocks writing |
| C | Category | Suggested closed enum; not user-confirmed |
| D | Created At | Message receipt date, MM/DD/YYYY, Asia/Ho_Chi_Minh |
| E | Description | Original report after verified leading mentions are stripped |
| F | Reference (Image/Video) | Message HTTP(S) URLs joined by newline; otherwise N/A |
| G | Type | BUG, IMPROVEMENT or FEATURE REQUEST, confirmed by sender |
| H | Priority | P2 |
| I | Status | OPEN |
| J | Note | Optional duplicate hint naming up to three existing No values; empty when unmatched |

Share the spreadsheet with the existing service-account email as Editor. Writes use
USER_ENTERED, so verify the Sheet locale parses ambiguous month-first dates correctly.
Task Deadline column D also uses MM/DD/YYYY; convert existing day-first values before rollout.
See [the complete configuration handoff](feedback-config-handoff.md).

Reminder Sheet reads use month-first `mm/dd` in the current Vietnam year, matching `mm/dd/yyyy`; ISO `yyyy-mm-dd` remains supported. Chat extraction input remains day-first.

Partial feedback configuration logs one warning with missing variable names grouped as SeaTalk/Sheets, never values. Empty feedback configuration logs only a disabled info line. A missing signing secret for an enabled public bot logs a clear error and exits with status 1. `/api/health.feedback` uses `extractor` and `extractionConfigured`; the top-level Tasks keys are unchanged.

## Legacy names

Rename these settings in the owner's real `.env` and deployed environment, keeping values private.
The shared `src/env-names.js` resolver is used by the server, ZIP packager and device setup.
New names win even if explicitly empty. A legacy-only value is accepted with one warning
listing names and replacements, never values. No legacy setting configures Feedback.
The ZIP always emits new names; the owner's local file is never rewritten.

| Old Tasks name | New Tasks name |
|---|---|
| SEATALK_APP_ID | TASKS_SEATALK_APP_ID |
| SEATALK_APP_SECRET | TASKS_SEATALK_APP_SECRET |
| SEATALK_SIGNING_SECRET | TASKS_SEATALK_SIGNING_SECRET |
| SEATALK_ACCESS_TOKEN | TASKS_SEATALK_ACCESS_TOKEN |
| GOOGLE_SHEETS_SPREADSHEET_ID | TASKS_GOOGLE_SHEETS_SPREADSHEET_ID |
| GOOGLE_SHEETS_SHEET_NAME | TASKS_GOOGLE_SHEETS_SHEET_NAME |
| GOOGLE_SHEETS_RANGE | TASKS_GOOGLE_SHEETS_RANGE |
| GOOGLE_SHEETS_WRITE_ENABLED | TASKS_GOOGLE_SHEETS_WRITE_ENABLED |

`TASK_EXTRACTOR` stays unchanged. Shared settings stay unprefixed: `SEATALK_API_BASE_URL`,
`HOST`, `PORT`, `GOOGLE_SERVICE_ACCOUNT_KEY_PATH`, `GOOGLE_OAUTH_*`, `AUTH_*`, `CHATFLOW_*`,
`COMPASS_*` and `HOLIDAY_DATES`. The SeaTalk base URL applies to both clients.
Existing `FEEDBACK_*` names are unchanged. New optional `FEEDBACK_SEATALK_ACCESS_TOKEN`
is an alternative to that bot's app ID/secret; `FEEDBACK_GOOGLE_SHEETS_RANGE` defaults to `A:J`.
Each enabled public bot requires its own signing secret and Sheet ID plus either matching app
credentials or its own pre-issued token. Partial groups fail packaging before any ZIP is created.

Rebuild the committed revision with the offline packager and replace the deployed configuration
as one complete set. Renaming variables alone needs no new keys or Sheet sharing changes;
share a newly selected Feedback Sheet with the existing service account as Editor.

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


## GitHub mode configuration

Webhook mode needs GITHUB_WEBHOOK_SECRET; polling needs GITHUB_TOKEN. Both can operate together.
Every selected GitHub configuration in the ZIP packager requires dedicated
SeaTalk app ID/secret (or SeaTalk access token), plus either detector credential. A webhook secret
is optional for polling-only deployment. Never reuse a Tasks credential as an implicit fallback.

Use a fine-grained PAT with read access to Pull requests and Contents, selecting every watched
repository explicitly; organization approval may also be required. Classic PATs need appropriate
repository access (including repo scope for private repositories). Rotate/replace the token privately
and restart after expiry or a 401. GITHUB_TOKEN is distinct from GITHUB_SEATALK_ACCESS_TOKEN.
The POST registration check returns a Vietnamese 400 for inaccessible repos or invalid tokens;
webhook-only registration uses the same configured registry. GET /api/github and SSE include mode/poll health, never PATs.

At the default 30 seconds, more than 25 repositories triggers a budget warning. The dashboard
registration cap remains 200 including configured seeds; compare calls and pagination consume extra
requests. Sheet registrations and heads survive fresh ZIPs. With no configured Sheet, restore both local files to retain cursors.

## GitHub group setting

Create `GitHubSettings` (or `GITHUB_SETTINGS_SHEET_NAME`) manually in the registry spreadsheet
with `Key | Value | Updated By | Updated At` headers (A:D), shared with the service account as
Editor. The app writes one `alert_group_id` row using RAW values; it never creates headers.
Owner-only `PUT /api/github/settings` accepts a trimmed 1–128 character ID made of letters,
digits, underscores and hyphens; an empty string clears the website value. Writes record the
session email and ISO timestamp. Tasks A:I and Feedback A:J contracts are unchanged.

A nonempty Sheet value wins over `GITHUB_ALERT_SEATALK_GROUP_ID`. Without a spreadsheet, an
atomic `.data/github-settings.json` provides the website override instead. Dashboard sources
are `Website (Google Sheet)`, `Website (file local)` or `Biến môi trường`. Registry and settings
load before polling starts; inbound alerts also wait for loading. Failed settings reads block
settings writes, show a safe error and allow env fallback delivery. GET /api/github exposes the
effective ID only to owners; viewers and all shared SSE packets receive `Đã cấu hình` instead.
Every send/retry resolves the current group; saving never replays already-sent alerts.
The packager accepts GitHub profiles without an env group, but still requires dedicated SeaTalk
credentials and a webhook secret or GitHub token. Fresh ZIP deployment durability relies on the
Sheet; local development must retain the settings file separately.

GitHubRepos ignores fully blank rows. Invalid/duplicate rows display a warning with Sheet row
numbers; valid repos continue polling and updating D:E. Add/remove is blocked until repair,
then re-reads the registry. Removal writes the full block before clearing only the leftover tail.
The test-alert response/log may identify the requesting owner; the group card uses a fixed title.

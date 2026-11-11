# Feedback Collection configuration handoff

Implementation is complete for offline use. The separate SeaTalk app and Google Sheet do not
exist yet. No workspace credentials were read or changed, no live integration calls were made,
and no deployment was performed. Keep the optional example block empty until setup is ready.

## Owner values in .env

Fill these names in the server's `.env` (uncomment the matching `.env.example` block). Never
commit or paste credential values into reports. Supply the entire app/Sheet group together.

| Name | Source / value to supply |
|---|---|
| FEEDBACK_SEATALK_APP_ID | New Feedback app's Basic Info & Credentials → App ID |
| FEEDBACK_SEATALK_APP_SECRET | The same app's App Secret |
| FEEDBACK_SEATALK_ACCESS_TOKEN | Optional pre-issued Feedback app token instead of app ID/secret |
| FEEDBACK_SEATALK_SIGNING_SECRET | The same app's Event Callback Signing Secret; required for public binding |
| FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID | New Sheet URL's segment between `/spreadsheets/d/` and the next slash; a full URL is also accepted |
| FEEDBACK_GOOGLE_SHEETS_RANGE | Optional A:J write range (default `A:J`) |
| FEEDBACK_GOOGLE_SHEETS_SHEET_NAME | Exact worksheet/tab name; default `Sheet1` |
| FEEDBACK_GOOGLE_SHEETS_WRITE_ENABLED | `false` while preparing; `true` only when ready to append confirmed feedback |
| FEEDBACK_EXTRACTOR | `rules` by default; optional `chatflow`, `compass` or `auto` using existing CHATFLOW_* / COMPASS_* settings |

The existing GOOGLE_SERVICE_ACCOUNT_KEY_PATH is shared. No second key, Google OAuth client,
allowlist or session secret is needed. Existing task variables retain their task-bot meanings.
Missing app ID/secret (without a pre-issued token) or spreadsheet ID disables feedback with a log line and 503 callbacks;
an enabled feedback bot without a signing secret refuses startup on a non-loopback HOST.
The packager requires a signing secret and spreadsheet ID plus app ID/secret or a pre-issued token if any FEEDBACK_* is set.

## New SeaTalk app

1. Create the separate Feedback Collection bot app and fill the three matching credentials above.
2. Set callback URL to `<public-origin>/feedback/callback` (the existing configured public origin
   would yield `https://craftland-duck.demo.ved.com.vn/feedback/callback`). Deploy the complete
   configuration before asking SeaTalk to verify it; an unconfigured route returns 503.
3. Subscribe to `new_mentioned_message_received_from_group_chat`, `message_from_bot_subscriber`
   (the runtime also accepts `new_bot_subscriber_message`) and `interactive_message_click`.
   Thread replies are ignored. Verification events use the existing challenge response behavior.
4. Enable **Send Message to Bot User** and group-message sending permissions for the intended
   users/groups; set the app's Service Scope accordingly and add the bot to the intended group.
   Feedback does not need the task bot's employee-lookup/reminder flow.
5. Verify mention and DM delivery, sender email, type redraw and sender-only confirmation on
   the newly configured app. These live checks have not been performed.

## New Sheet and date migration

Create the worksheet named by FEEDBACK_GOOGLE_SHEETS_SHEET_NAME (default `Sheet1`). Manually
set A1:J1, in this exact order:

```text
No, Name, Category, Created At, Description, Reference (Image/Video), Type, Priority, Status, Note
```

Share the new spreadsheet with the existing service account's `client_email` as **Editor**.
The application does not write headers. Format feedback column D (Created At) as `MM/DD/YYYY`.
Name is lowercase sender email, Category is suggested, Reference is newline-separated message
URLs or `N/A`, Type is user-confirmed, Priority is always `P2` and Status is always `OPEN`.

Also format task Sheet Deadline column D as `MM/DD/YYYY` and **convert existing DD/MM/YYYY
values before rollout**. Merely changing display formatting does not convert old text cells.
Chat input remains day-first. Reminder full-date reads become month-first; no-year
`mm/dd` is month-first in the current Vietnam year, and ISO `yyyy-mm-dd` is still accepted.
USER_ENTERED parsing depends on Sheet locale. Verify an ambiguous value such as `05/06/2026`
means May 6, plus an unambiguous value such as `09/18/2026`, before enabling writes.

## Ship the complete configuration

Follow [deploy-duck](../.agents/skills/deploy-duck/SKILL.md); this handoff does not deploy.
On another device follow its [new-device setup reference](../.agents/skills/deploy-duck/references/new-device.md)
first. Once all local inputs are ready and the intended revision is committed, run:

```powershell
./.agents/skills/deploy-duck/scripts/build-demo-zip.ps1 -Extractor rules
```

Choose the Tasks extractor deliberately; FEEDBACK_EXTRACTOR selects feedback independently.
The packager validates the optional feedback group, carries the selected feedback fields and
preserves shared provider credentials required by either bot. It remaps the existing approved
service-account and allowlist files and preserves the session secret using the normal flow.
Do not upload incomplete credentials one integration at a time. Keep the credential-bearing
ZIP outside Git; upload/check/deploy it through the skill and remove the exact ZIP afterward.

After deployment verify `/healthz`, normal dashboard login, both tab statuses, `/api/google/status`
and `/api/feedback/google/status`. Check the feedback callback challenge and app event delivery.
With owner authorization for the actual write, confirm a single test report, change its Type,
confirm twice and verify one row plus the completed button-free card. Also smoke-test Tasks
and the month-first deadline migration. These deployment/live-write checks remain outstanding.

## Verification limits and operational behavior

- Automated tests use fake HTTP clients, VM handler evaluation and a fake dashboard DOM. No real
  credentials, listener startup, browser layout, provider access, app permissions or hosted
  deployment were verified. Live callbacks may expose different identity or media fields.
- Attachment URLs in mention payloads are unverified. The implementation extracts only HTTP(S)
  URLs from text; opaque attachment IDs are not fetched and Reference safely defaults to N/A.
- Sheet locale interpretation of USER_ENTERED month-first dates is not verified on a real Sheet.
- Drafts, queues and deduplication are process-local. Restart loses unconfirmed drafts; history
  clear affects both dashboard tabs but retains drafts. No durable cross-process exactly-once
  guarantee exists. Check the Sheet before retrying an append with an uncertain transport outcome.
- The feedback fixture suite runs under `npm test`; a separate feedback evaluator CLI was not
  added. Category suggestions are keyword-based by default and cannot be edited on the card.

Reminder Sheet reads use month-first `mm/dd` in the current Vietnam year, matching `mm/dd/yyyy`; ISO `yyyy-mm-dd` remains supported. Chat extraction input remains day-first.

Tasks settings now use `TASKS_SEATALK_*` and `TASKS_GOOGLE_SHEETS_*`; see the [legacy migration table](integrations-and-config.md#legacy-names). Feedback never inherits legacy Tasks credentials.

## Duplicate Note migration

Add `Note` manually in J1 before rollout. Feedback now appends ten columns (A:J);
A:I values and the Tasks A:I contract are unchanged. Update any explicit feedback range
override that ends at I to include J; explicit overrides are still honored. Code never writes headers.
Only the new row receives a Vietnamese hint such as `Có thể trùng với No 12, 15`;
no match leaves J empty. Existing rows are never modified and a duplicate never blocks an append.

The queued A2:J read supplies both max(No)+1 and duplicate candidates. Matching spans every
Status and sender, ignores missing/non-numeric No or empty Description, and strips Sheet literal
prefixes. It folds case/diacritics/punctuation, drops a small Vietnamese/English stopword list
and tokens shorter than two characters. Exact matches score 1; containment with at least four
meaningful tokens in the shorter text scores 0.95; token Jaccard >= 0.6 requires equal Type.
The pure matcher accepts threshold and requireSameType overrides; runtime uses these defaults.
At most three unique matches are ranked by score then descending No. These are review hints,
not semantic guarantees; common wording can match and paraphrases can be missed.

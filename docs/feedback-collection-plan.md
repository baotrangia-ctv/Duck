# Plan: Feedback Collection tab and bot (+ MM/DD/YYYY deadline)

Status: approved proposal, ready for Codex. Not implemented.

## 0. Decisions (final)

1. Task Sheet column D (Deadline) is written as **MM/DD/YYYY** (breaking contract change).
   The live Sheet column will be reformatted by the owner to match.
2. Feedback Sheet "Created At" is written as **MM/DD/YYYY** (date only, Asia/Ho_Chi_Minh).
3. Feedback "Reference (Image/Video)" defaults to **`N/A`**. Optionally fill with URLs found in
   the message text (or attachment URLs if the payload exposes them); otherwise `N/A`.
4. Feedback bot handles the **group mention event and direct messages**; thread-reply events are ignored.
5. Add **`feedback`** to the allowed commit scopes in AGENTS.md and docs/git-workflow.md.

## 0.1 Authorization for the implementing agent (Codex)

- Allowed: commit locally on `master`, following AGENTS.md and docs/git-workflow.md
  (explicit paths, green `npm test`, Conventional Commits, inspect `git log -1 --stat`).
- Not allowed: push, open a PR, create/rename/switch branches, amend, rebase, hard-reset,
  bypass hooks, change git config.
- Do not print, read or commit `.env`, `.auth/`, `.oauth/` or any key. Do not call external
  services (no real SeaTalk/Google/LLM calls); tests use fakes only. Do not start the server
  with real credentials.
- The new bot, new SeaTalk app and new Sheet are **not yet configured**. Implement everything with
  empty/placeholder config in `.env.example`, make the feature degrade gracefully when
  unconfigured, and finish with a **config handoff report** (section 6). The owner fills real values later.
- Leave the pre-existing untracked `docs/reminder-feature-plan.md` alone (do not stage it).

## 1. Current flow (reviewed)

- One SeaTalk bot posts to `/callback` (aliases `/seatalk/callback`, `/webhook/seatalk`).
  `handleWebhook` checks the signature, `addMessage` deduplicates and stores the record,
  `shouldProcessMessage` + `processTask` run extraction, a confirmation card is sent, and
  Confirm writes a TODO row (A–I) through `GoogleSheetsClient`.
- `server.js` is a monolith with module-level singletons: one `seatalk` client, one
  `googleSheets` client, one `signingSecret`, one `messages` list, `threadSessions`,
  `confirmationDrafts`. Nothing is per-bot, so a second bot needs a "bot context".
- Task-specific code (thread routing, clarification, Sheet updates, ack, DONE, reminders) is not
  reusable for feedback and stays untouched.
- Reusable: signature check, `addMessage`/SSE broadcast, `SeaTalkClient`, service-account token
  provider, card-building style, `confirmation-auth.js`, Sheets request/append-queue logic,
  reminder-style mention stripping via `mentioned_list`.
- Dashboard: single page (`public/index.html`, `public/app.js`), one message list, task table
  columns ID/TASK/PIC/CREATOR/DEADLINE/…

## 2. Work item A — Deadline output MM/DD/YYYY (`deadline`, breaking)

Output and storage format becomes `MM/DD/YYYY`. Keep Vietnamese chat **input** parsing day-first
(a user typing `18/9` or `18/9/2026` means 18 Sep); only output/Sheet reads change.

Find and update every producer/consumer (grep `DD/MM`, `dd/mm`, `formatDeadlineDate`,
`normalizeDeadline`, `resolveDeadlineQuickPick`, `deadline-status`, `sheet-task-updates`):
- `src/task-extractor.js`: `EXTRACTION_PROMPT` schema/examples, `normalizeDeadline`, output formatting.
- `rules/DEADLINE_POLICY.md`, `rules/AGENTS.md`: output `MM/DD/YYYY`; state input is still day-first.
- `src/seatalk.js`: `formatDeadlineDate`, quick-pick values/labels, card text.
- `src/deadline-status.js` (reminders): Sheet date parsing now `mm/dd/yyyy`; keep `yyyy-mm-dd`;
  decide and document `dd/mm` short form (it was "current Vietnam year" day-first; keep day-first for
  the no-year form only if unambiguous in tests, otherwise drop it and document).
- `src/sheet-task-updates.js` and `server.js`: any deadline comparison/merge/parse of Sheet values.
- `README.md`, `docs/integrations-and-config.md` (column D), `docs/extraction.md`, `docs/flows.md`,
  `docs/gotchas.md` (note: USER_ENTERED + Sheet locale; existing old-format rows are the owner's to convert).
- Fixtures `test/fixtures/extraction-cases.json` and tests (`task-extractor`, `task-reminder`,
  `deadline-status`, `sheet-task-updates`, `seatalk-*`, `google-sheets`); `npm run eval:extract -- --provider rules` must pass.
- Dashboard needs no conversion (it shows the stored extraction value).
Commit: `feat(deadline)!: write deadlines as mm/dd/yyyy` with a `BREAKING CHANGE:` footer.

## 3. Work item B — Dashboard tabs (`dashboard`)

- Tab bar in `index.html`: **Tasks Assignment** (existing content) and **Feedback Collection**.
  Hash routing (`#tasks`, `#feedback`), remembered tab, works for owner and viewer, all Vietnamese UI text.
- `addMessage` tags each record with `bot: "tasks" | "feedback"`; the client filters per tab.
  Metrics, activity feed, webhook URL (`/callback` vs `/feedback/callback`), setup card and Sheets status are per tab.
- Feedback table: NO, NAME, CATEGORY, CREATED AT, DESCRIPTION, REFERENCE, TYPE, PRIORITY, STATUS plus
  processing state (same pattern as `processingMarkup`).
- Extend `/api/google/status` (or add `/api/feedback/google/status`) for the feedback Sheet; keep
  the existing response shape backward compatible and update `src/access-control.js` route table + tests.
- Clear/test-message owner actions: `DELETE /api/messages` clears both tabs' history; add
  `POST /api/feedback/test-message` (owner only, no card, no Sheet write) mirroring `/api/test-message`.

## 4. Work item C — Multi-bot plumbing (`server`, `config`)

- Per-bot context `{ id, seatalk, signingSecret, sheets, extractor }`. `signaturesMatch`,
  `handleWebhook`, `addMessage` take the context. Tasks-bot behaviour must be unchanged
  (run the full suite first as baseline, keep this refactor mechanical).
- Route `POST /feedback/callback` (alias `/webhook/seatalk-feedback`), public like the others,
  verified with the feedback signing secret; `event_verification` handled the same way.
  If the feedback bot is not configured, the route returns a clear JSON error (503) and `/callback` is unaffected.
- Env (all optional; feature disabled with a log line when incomplete):
  `FEEDBACK_SEATALK_APP_ID`, `FEEDBACK_SEATALK_APP_SECRET`, `FEEDBACK_SEATALK_SIGNING_SECRET`,
  `FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID`, `FEEDBACK_GOOGLE_SHEETS_SHEET_NAME` (default `Sheet1`),
  `FEEDBACK_GOOGLE_SHEETS_WRITE_ENABLED` (default false), optional `FEEDBACK_EXTRACTOR` (default `rules`).
  The service-account key is shared; the new Sheet must be shared with the same service-account email as Editor.
- A non-loopback bind also requires a non-empty `FEEDBACK_SEATALK_SIGNING_SECRET` when the feedback bot is enabled.
- Update `.env.example` (new commented block with empty values), `docs/integrations-and-config.md`
  and the deploy-duck packager/skill (+ `test/deploy-package.test.js`, `test/prepare-device.test.js`
  if affected): feedback variables are an optional group; if any is set, all required ones must be.
Commits: `refactor(server): ...` then `feat(config): ...`.

## 5. Work item D — Feedback flow (`extractor`, `card`, `sheets`, `server`, `feedback`)

Flow: mention/DM → dedupe → extract → confirmation card → Confirm → append row.
No thread sessions, routing, clarification, chat revision, reminders, DONE or ack.

- `src/feedback-extractor.js`: rules-first (Vietnamese + English keywords, diacritic-insensitive)
  returning `{ description, category, type, references }`; optional LLM through the existing provider
  settings with closed enums, falling back to rules. Category: PERFORMANCE, SCRIPTING, PHYSICS, UI/UX,
  GAMEPLAY, TOOL, BUILD, VFX, DOCUMENT, OTHER (fallback OTHER). Type: BUG, IMPROVEMENT,
  FEATURE REQUEST (fallback IMPROVEMENT when unclear). Strip bot mentions with the `mentioned_list`
  logic used for reminders. Empty description → Vietnamese reply asking for content, no card.
  Add a `rules/FEEDBACK_POLICY.md` (category/type/reference rules) loaded like other rule files.
- `src/feedback-card.js` (Vietnamese copy): shows Name, Description, Category (info only), Reference,
  Priority P2, Status OPEN; buttons **BUG / IMPROVEMENT / FEATURE REQUEST** with the selected one marked
  (e.g. `✓ BUG`) plus **Confirm**. A type click redraws the card with the new mark. Completed card has no buttons.
- Button grammar (additive, separate parser `src/feedback-routing.js`, task grammar untouched):
  `fb:confirm:<draftId>`, `fb:confirmed:<draftId>`, `fb:type:<draftId>:BUG|IMPROVEMENT|FEATURE_REQUEST`.
  Document in `docs/flows.md`.
- Authorization: only the original sender (`confirmation-auth.js` identity) may change type or confirm.
- State: in-memory `feedbackDrafts` Map; restart drops unconfirmed drafts (document in gotchas).
- `src/feedback-sheets.js`: columns A–I = No, Name, Category, Created At, Description,
  Reference (Image/Video), Type, Priority, Status. No = max(A)+1 under an append queue,
  `USER_ENTERED`, Name = sender email lowercased, Created At `MM/DD/YYYY` (Asia/Ho_Chi_Minh),
  Reference URLs joined by newline or `N/A`, Priority `P2`, Status `OPEN`. If SeaTalk gives no sender email,
  tell the user in Vietnamese and do not write. The header row is not written by the app. Reuse the token provider;
  share request/queue helpers with `google-sheets.js` only through a small behaviour-preserving extraction.
- Gates mirror tasks: write flag, configured, authorized → `paused` / `not_configured` / `auth_required` /
  `failed`; a repeated Confirm click must not append twice (draft state `writing`/`written`).
- After a write, replace the card with the completed state showing the written No.

## 6. Tests (`node:test`, fakes via `fetchImpl`/`globalThis.fetch` in try/finally)

- feedback-extractor with new `test/fixtures/feedback-cases.json`: category/type per class, mention stripping,
  empty text, reference handling; an eval path like `npm run eval:extract` for feedback if cheap.
- feedback-routing, feedback-card (suggested type marked per type, completed card has no buttons),
  feedback-sheets (row order/shape, No allocation, defaults, `N/A`, date format).
- Server integration: signatures per bot (tasks secret rejected on feedback route and vice versa),
  mention → card, type click → redraw, confirm → exactly one append, non-sender rejected,
  thread event ignored, unconfigured feedback bot → 503 and `/callback` unaffected,
  access-control route table for new routes.
- Deadline format tests per Work item A. Full existing suite stays green.

## 7. Docs

`docs/architecture.md`, `flows.md` (new section for Feedback), `integrations-and-config.md`, `testing.md`,
`gotchas.md`, `INDEX.md`, root `AGENTS.md` (repo map, endpoints, new `feedback` scope), `docs/git-workflow.md`
(scope list), README. Agent docs in English; bot copy in Vietnamese.

## 8. Commit order (each: explicit paths, green `npm test`, local commit only)

1. `docs(config)`: this plan and the Codex prompt (stage only those two files).
2. `feat(deadline)!`: Work item A.
3. `refactor(server)`: per-bot context, no behaviour change.
4. `feat(config)`: env, `.env.example`, packager.
5. `feat(extractor)`: feedback extractor, rules, fixtures.
6. `feat(card)` + `feat(sheets)`: card, grammar, sheet client.
7. `feat(server)`: `/feedback/callback` flow orchestration + SSE tagging.
8. `feat(dashboard)`: tabs and Feedback table.
9. `docs(config)`: docs and scope list update (can be folded into earlier commits when files overlap).

## 9. Config handoff report (Codex must output this at the end)

List, with exact names and where each goes, everything the owner must still do:
- Values to fill in `.env` (never printed): all `FEEDBACK_*` variables and what each maps to in the
  SeaTalk console / Google Sheet URL.
- New SeaTalk app: callback URL `<public-origin>/feedback/callback`, event subscriptions (mentioned message
  in group chat, message from bot subscriber, interactive message click), scopes (send message to bot user /
  group), signing secret.
- New Sheet: tab name, header row A1:I1 = `No, Name, Category, Created At, Description, Reference (Image/Video), Type, Priority, Status`,
  share with the service-account email as Editor, date columns formatted for `MM/DD/YYYY`
  (also reformat the task Sheet Deadline column D; old DD/MM/YYYY rows need converting).
- Any packager/deploy-duck steps needed to ship the new variables.
- Anything not verified (e.g. attachment URLs in mention payloads, Sheet locale handling of `MM/DD/YYYY`).

## 10. Risks

- Singleton refactor of `server.js` is the main regression risk; keep it mechanical and test-first.
- Deadline format flip is breaking for existing Sheet rows and for the reminder parser; day/month ambiguity
  must be covered by tests.
- Media in mention payloads is unverified; default `N/A` is safe.
- Keyword rules will misclassify some feedback; Type is user-confirmed, Category is not, so fallback is OTHER.

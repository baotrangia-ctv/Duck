# Codex prompt: GitHub PR polling update (30 s, durable registry, concise cards)

Paste everything below the line into Codex, run from `D:\Craftland\BotChat`.

Context for the owner: this prompt follows a review of commit `03bd7e4` (polling mode). It covers
three requested changes plus four review fixes. The SeaTalk documentation site is a JavaScript-only
app that could not be read here (see `docs/seatalk-input-form-findings.md`), so the URL-button
schema below is **unverified** and the prompt requires a safe fallback.

---

You are updating the GitHub PR alert feature in this repository.

1. Read first: `AGENTS.md`, `src/AGENTS.md`, `test/AGENTS.md`, `docs/git-workflow.md`, `docs/testing.md`,
   the GitHub sections of `docs/flows.md` and `docs/gotchas.md`, `docs/seatalk-input-form-findings.md`, and the
   current code: `src/github-poller.js`, `src/github-watch.js`, `src/github-repos.js`, `src/github-webhook.js`,
   `src/sheets-client.js`, `src/feedback-sheets.js` (as an example `SheetsClient` subclass), `src/seatalk.js`
   (`SeaTalkClient.request`), the GitHub wiring in `server.js`, the GitHub tab in `public/app.js` and
   `public/index.html`, `test/github-poller.test.js`, `test/github-watch.test.js`,
   `test/deploy-package.test.js` and `.agents/skills/deploy-duck/scripts/build-demo-zip.ps1`.

2. Git rules (authorized for this task): run `git branch --show-current` and `git status --short` first; work
   on `master` only (stop and ask otherwise). Commit locally after each green work item below (A–D in order),
   staging explicit paths only, inspecting `git diff --cached --stat` and `git diff --cached`, running
   `npm test`, then `git log -1 --stat`. Conventional Commits with an allowed scope (`server`, `seatalk`,
   `card`, `sheets`, `dashboard`, `config`). Never push, open a PR, switch branches, amend, rebase,
   hard-reset, bypass hooks or change git config.

3. Safety: never read, print or commit `.env`, `.auth/`, `.oauth/`, `.data/` or any token/key. Never log,
   broadcast or return the GitHub token. Tests stay offline (inject `fetchImpl`, clocks and fake Sheets/SeaTalk
   clients); do not call GitHub, Google or SeaTalk and do not start the server with real credentials.

## A. Poll interval 30 seconds — `fix(server)` or `feat(server)`

- Default `GITHUB_POLL_INTERVAL_SECONDS` to **30**; clamp to minimum **30**, maximum 3600. Keep the first
  cycle ~10 s after start, the no-overlap guard and sequential repo polling.
- Budget guard: GitHub allows 5,000 authenticated requests/hour. At startup and whenever the repo list
  changes, compute `estimate = repoCount * 3600 / interval` (one list request per repo per cycle; conditional
  304 responses normally do not count, but do not rely on that). If `estimate > 3000`, log a warning and show
  a Vietnamese dashboard warning such as "30 repo × 30 giây có thể vượt giới hạn GitHub API; nên tăng
  GITHUB_POLL_INTERVAL_SECONDS". Do not silently change the interval.
- Document that GitHub list responses can lag a few seconds to about a minute behind a push, so 30 s polling
  bounds our delay, not GitHub's.

## B. Durable repo registry and poll state in Google Sheets — `feat(sheets)`

Problem: `.data/github-repos.json` and `.data/github-poll-state.json` are lost on every fresh Demo System
ZIP deploy, so owners must re-register repos and every repo re-baselines (missing changes made during the
deploy gap). `GITHUB_WATCH_REPOS` only helps if `.env` is edited before each deploy.

- Store registrations and per-repo PR heads in a dedicated tab of a Google Sheet using the existing service
  account and `SheetsClient` transport/queue (new subclass, e.g. `src/github-sheets.js`; do not touch the
  Tasks A–I or Feedback A–J contracts or their write flags).
- New env: `GITHUB_REPOS_SPREADSHEET_ID` (defaults to `TASKS_GOOGLE_SHEETS_SPREADSHEET_ID`) and
  `GITHUB_REPOS_SHEET_NAME` (default `GitHubRepos`). The owner creates the tab manually with header row
  `Repo | Added By | Added At | PR Heads | Last Poll At` (A:E). The app never writes headers.
  Column D holds compact JSON `{"<number>":"<headSha>"}` plus the initialized flag, e.g.
  `{"initialized":true,"prs":{"12":"abc…"}}`; keep it under 40,000 characters (truncate oldest PR numbers
  and mark the repo `truncated` if needed).
- Startup: if the Sheet is configured, load A2:E **before** the first poll. The Sheet is the source of
  truth; the `.data` files become a local fallback only when no Sheet is configured (local development).
  If the Sheet read fails, fail closed: show the error on the dashboard, retry on later cycles, do **not**
  poll and **never** overwrite the Sheet with an empty or partial list. Merge `GITHUB_WATCH_REPOS` seeds as
  today (read-only, not written to the Sheet).
- Writes go through the client queue: register = append a row; remove = rewrite the whole A2:E block
  (clear then update) so no gaps remain; PR heads = update only that repo's D:E cells, and only when the
  heads or initialized flag changed (never every 30 s). A Sheet write failure must not lose the in-memory
  state; retry the write on the next cycle and show a per-repo warning.
- Registration API result must report whether the Sheet write succeeded; a failed append rejects the
  registration with a Vietnamese error.
- Dashboard: show where registrations are stored ("Google Sheet · tab GitHubRepos" or "file local") and any
  Sheet error. `/api/github` stays viewer-readable; changes stay owner-only.
- Config inventory and packaging: add the new env names to the table in
  `docs/integrations-and-config.md`, the packager key list, commented lines in `.env.example`, and the
  expected list in `test/deploy-package.test.js`.

## C. Concise SeaTalk alert card — `feat(card)`

Replace `buildGithubPrAlertMessage` output. Keep `tag: "interactive_message"`, one `title` element and one
`description` element with `format: 1`. **Bold (`**text**`) in descriptions is proven in production** by
existing task cards; do not rely on other markdown (links, inline code, lists, headings) until verified.

PR opened (also used for reopened with "♻️ PR mở lại"):

    title:       🆕 PR mới · {repo} #{number}
    description: **{title}**{ " (draft)" if draft}
                 👤 {author} · {headRef} → {baseRef}
    buttons:     [Xem PR → pull URL]  [Mở repo → https://github.com/{repo}]

PR updated:

    title:       🔄 PR cập nhật · {repo} #{number}
    description: **{title}**
                 ➕ {count} commit mới{ " (force push)" if forcePush}:
                 • {sha7} — {first line of message}
                 • … (at most 5 lines, then "• … và {n} commit khác")
                 👤 {pusher or author} · {headRef} → {baseRef}
    buttons:     [Xem thay đổi → compare URL, or {pull URL}/files when beforeSha is unknown]  [Xem PR → pull URL]

Rules:
- Drop the old lines: Repo/Tác giả labels, "Head commit", "Tổng số commit", "Danh sách commit đã rút gọn",
  the plain "Link"/"So sánh" lines. When the webhook payload has no commit list, use
  `➕ Có commit mới ({before7} → {after7})` and keep the compare button.
- Length: card title ≤ 100 chars (truncate the repo/PR title with "…"); PR title ≤ 120; commit message
  first line ≤ 72; whole description ≤ 1,000 chars. Collapse whitespace/newlines in GitHub text and
  neutralize markdown control characters (`*`, `_`, `` ` ``, `[`, `]`) in GitHub-provided text with one
  helper so bold cannot be broken or injected.
- Buttons use a URL-opening button. Expected (UNVERIFIED) SeaTalk shape, one `button` element each (or one
  `button_group` with two buttons):

      { "element_type": "button", "button": { "button_type": "redirect", "text": "Xem PR",
        "mobile_link":  { "type": "web", "path": "<https URL>" },
        "desktop_link": { "type": "web", "path": "<https URL>" } } }

  Only https://github.com/ URLs are allowed in buttons.
- **Fallback (required):** extend `SeaTalkClient.request` errors with `httpStatus` and SeaTalk `code`
  properties (keep the existing message text). If a card with buttons is rejected with an API-level error
  (HTTP 2xx/4xx with a nonzero SeaTalk `code`, not a network error or 5xx), immediately resend the same
  content **without buttons**, adding one plain line `🔗 {pull URL}`; remember in memory that buttons were
  rejected and use the no-button form for later alerts until restart. Record on the event which form was
  sent. Log the HTTP status and SeaTalk code (never tokens).
- "Gửi alert thử" sends a sample **PR cập nhật** card (2 commits, buttons) to the group and reports in the
  API/dashboard whether the button form or the fallback was delivered, so the owner can confirm the
  schema in a real group.

## D. Review fixes from commit 03bd7e4 — `fix(server)`

1. **Retry spam.** When an alert is `not_configured` or fails, every poll cycle creates a new dashboard
   event and re-sends; at 30 s this floods the event list and, after recovery, may not be obvious. Change:
   keep one pending-alert entry per alert ID and update that same dashboard event on retries
   (`attempts`, `lastAttemptAt`), instead of adding a new event each cycle.
2. **Unbounded retries.** Retry a failed send with backoff (30 s, 1 m, 2 m, 5 m, then every 10 m). After
   24 h or 20 attempts, give up: mark the event "Bỏ qua sau nhiều lần gửi lỗi", advance the stored head SHA
   and continue. While the group or SeaTalk credentials are not configured, do not poll alerts into the
   queue at all: still baseline/advance state and show "Chưa cấu hình gửi alert" on the dashboard, so the
   first alert after configuration is a real new change, not a backlog.
3. **Lost diagnostics.** The failure text became a generic "Gửi alert SeaTalk thất bại." Keep a short safe
   reason on the event: SeaTalk HTTP status and `code` (e.g. "SeaTalk từ chối tin nhắn (HTTP 200, code
   1003)") or "Không kết nối được SeaTalk". Never include tokens or request bodies.
4. **Rate-limit pause and SIGTERM.** Also stop the poller on `SIGTERM` (container platforms use it), not
   only `SIGINT`.

## Tests (offline, `node:test`)

Add/adjust tests for: default and clamped 30 s interval and the budget warning; Sheet load before first
poll, fail-closed on read error (no poll, no overwrite), append/remove rewrite, D:E updated only on change,
40,000-char cap, file fallback without Sheet, seeds not written; exact card JSON for opened, reopened,
updated (with/without commit list, force push, >5 commits, draft), truncation and markdown neutralization;
button URL restriction; fallback resend without buttons on an API-level rejection, no fallback on network
errors, memory of the rejection, and event recording of the form; test-alert reporting; single event per
alert across retries, backoff schedule, give-up after the limit, no backlog while unconfigured, safe failure
reasons; SIGTERM stop. Update the env inventory tests. Keep `npm test` green.

## Docs (English) and README (Vietnamese)

Update `docs/flows.md`, `docs/gotchas.md` (Sheet tab setup, unverified button schema and fallback, 30 s
budget, GitHub-side lag), `docs/integrations-and-config.md`, `docs/architecture.md`, `docs/testing.md`,
`AGENTS.md` and the Vietnamese setup section of `README.md` (create the `GitHubRepos` tab with the header
row; the service account already has Editor on the Tasks Sheet).

## Final report

List commits and test totals, any deviation with reasons, and what remains unverified: the real SeaTalk
button schema (confirm with "Gửi alert thử"), real GitHub API behavior/latency, Demo System outbound access
to `api.github.com`, and Google Sheet writes on the deployed server.

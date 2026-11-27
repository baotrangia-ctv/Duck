# Codex prompt: GitHub PR dashboard update (setup cards, event column, group ID on the web)

Paste everything below the line into Codex, run from `D:\Craftland\BotChat`.

Context for the owner: this prompt follows a review of commits `fef203c`..`88436dd` (30 s polling,
Sheet persistence, concise cards, retry fixes). It covers three requested dashboard changes plus three
review fixes.

---

You are updating the GitHub PR alert feature and its dashboard tab in this repository.

1. Read first: `AGENTS.md`, `src/AGENTS.md`, `test/AGENTS.md`, `docs/git-workflow.md`, `docs/testing.md`,
   the GitHub sections of `docs/flows.md`, `docs/gotchas.md`, `docs/architecture.md` and
   `docs/integrations-and-config.md`, and the current code: `src/github-sheets.js`, `src/github-watch.js`,
   `src/github-poller.js`, `src/github-card.js`, `src/github-repos.js`, `src/sheets-client.js`,
   `src/access-control.js`, the GitHub wiring and routes in `server.js`, the GitHub tab in
   `public/index.html`, `public/app.js`, `public/styles.css`, the GitHub tests
   (`test/github-*.test.js`, `test/dashboard-feedback.test.js`), `test/deploy-package.test.js` and
   `.agents/skills/deploy-duck/scripts/build-demo-zip.ps1`.

2. Git rules (authorized for this task): run `git branch --show-current` and `git status --short` first;
   work on `master` only (stop and ask otherwise). Commit locally after each green work item (A–D in order):
   stage explicit paths only, inspect `git diff --cached --stat` and `git diff --cached`, run `npm test`,
   then `git log -1 --stat`. Conventional Commits with an allowed scope (`dashboard`, `server`, `sheets`,
   `config`, `card`). Making `GITHUB_ALERT_SEATALK_GROUP_ID` optional is not breaking (the env value still
   works); if you change any env name or default, mark it `!` with a `BREAKING CHANGE:` footer. Never push,
   open a PR, switch branches, amend, rebase, hard-reset, bypass hooks or change git config.

3. Safety: never read, print or commit `.env`, `.auth/`, `.oauth/`, `.data/` or any token/key. Never log,
   broadcast or return the GitHub token or SeaTalk credentials. Tests stay offline (fake fetch, fake Sheets
   and SeaTalk clients, injected clocks); do not call GitHub, Google or SeaTalk and do not start the server
   with real credentials. All dashboard and bot copy in Vietnamese; docs in English.

## A. Quick Setup: two cards, always visible — `feat(dashboard)`

- Replace the mode-dependent setup cards with two cards that are **always shown**, each with a small status
  badge ("Đang bật" / "Chưa bật") driven by `webhookConfigured` / `pollingConfigured`:
  1. **Thêm Webhook trên GitHub** — keep the current four steps (Payload URL with copy button, content type
     `application/json`, Secret = `GITHUB_WEBHOOK_SECRET`, event "Pull requests"). Add one note line:
     "Cần URL public nhận được request từ GitHub; nếu gateway chặn, dùng GitHub Token bên dưới."
  2. **Thêm GitHub Token** — steps:
     1. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** →
        Generate new token.
     2. Resource owner: tài khoản hoặc organization sở hữu repo (org có thể cần admin duyệt token).
     3. Repository access: **Only select repositories** (chọn repo cần theo dõi) hoặc **All repositories**.
     4. Permissions → Repository: **Pull requests: Read-only**, **Contents: Read-only** (Metadata tự có).
     5. Đặt ngày hết hạn, lưu token vào `GITHUB_TOKEN` trên server rồi deploy/restart.
     6. Đăng ký repo ở bảng bên trái; đợi "Lần poll gần nhất" (baseline) trước khi test.
     Link: `https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens`
     (`target="_blank" rel="noreferrer"`).
- Do not show token values or secrets anywhere; the cards only explain names.

## B. "Sự kiện GitHub gần đây" table — `feat(dashboard)`

- Remove the **NGƯỜI GỬI** column (header and cells). Columns become: THỜI GIAN · REPO · PR · SỰ KIỆN ·
  ALERT SEATALK.
- **SỰ KIỆN** must name the change:
  - `PR_OPENED` / `PR_REOPENED`: "PR mới" / "PR mở lại", plus "(draft)" when draft.
  - `PR_UPDATED` with `commitDetails`: "N commit mới" (+ " · force push" when set), then one line per
    commit `abc1234 — first line of message`, at most 3 lines, then "… và N commit khác". Each commit line
    is plain escaped text; the SHA may link to `https://github.com/{repo}/commit/{sha}` only after the
    existing `https://github.com/` URL check.
  - `PR_UPDATED` without commit details (webhook `synchronize` payloads): "Commit mới (abc1234 → def5678)"
    linking to the compare URL when both SHAs are valid hex.
  - Ignored/ping rows keep their current label.
  - Keep the small "polling" / "webhook" source marker under the label, not as a separate column.
- Make sure poll events keep `commitDetails`, `commitTotal`, `forcePush`, `draft` in the event record sent
  over SSE and `/api/github` (they are needed by the table); cap stored commit details at 5 per event.
- Update the CSS so the multi-line SỰ KIỆN cell wraps and the table still fits without the removed column;
  lower `.github-table` `min-width` accordingly.

## C. SeaTalk Group ID configured on the website, persisted in Google Sheets — `feat(server)`

Problem: the target group is only `GITHUB_ALERT_SEATALK_GROUP_ID`, which requires editing `.env` and
redeploying, and the packager currently fails without it.

- Storage: a new tab in the same spreadsheet as the repo registry (`GITHUB_REPOS_SPREADSHEET_ID`, default
  the Tasks spreadsheet), name from `GITHUB_SETTINGS_SHEET_NAME` (default `GitHubSettings`). The owner creates
  the tab manually with header `Key | Value | Updated By | Updated At` (A:D); the app never writes headers.
  Use one row with Key `alert_group_id`. Reuse the `SheetsClient` transport and queue (extend
  `GithubSheetsClient` or add a small sibling class); do not touch the Tasks/Feedback contracts.
  Without a configured Sheet (local development), fall back to `.data/github-settings.json` written
  atomically.
- Precedence: Sheet/file value if non-empty, else `GITHUB_ALERT_SEATALK_GROUP_ID` (kept as a fallback for
  existing deployments). The dashboard shows the effective source: "Website (Google Sheet)",
  "Website (file local)" or "Biến môi trường".
- Load the setting at startup before the first poll/alert, together with the repo registry; on a Sheet read
  error, fail closed for **writes** (do not overwrite), keep using the env fallback if present, and show the
  error. The watcher must read the group ID through a getter at send time (no restart needed after a change).
- API (owner-only, same-origin, add to `src/access-control.js`): `PUT /api/github/settings` with JSON
  `{ "groupId": "..." }`; validate trimmed 1–128 chars of `[A-Za-z0-9_-]` (empty string clears the website
  value and falls back to env). Record `Updated By` (session email) and `Updated At` (ISO). Return the new
  effective status. `GET /api/github` (viewer) includes `groupConfigured`, `groupSource`, and the group ID
  only for owners (viewers see "Đã cấu hình").
- Dashboard: in the GitHub tab connection card, an owner-only form "SeaTalk Group ID nhận alert" with input,
  **Lưu** button and status message; after saving, suggest "Bấm Gửi alert thử để kiểm tra bot đã ở trong
  group". Replace texts that say "Thiếu GITHUB_ALERT_SEATALK_GROUP_ID" with "Chưa cấu hình Group ID (nhập ở
  dashboard hoặc GITHUB_ALERT_SEATALK_GROUP_ID)". Keep all values escaped.
- Retries: changing the group ID does not resend already-sent alerts; pending retries use the new group on
  their next attempt.
- Packager and config: `GITHUB_ALERT_SEATALK_GROUP_ID` becomes optional in `build-demo-zip.ps1` (GitHub
  selection still requires the dedicated `GITHUB_SEATALK_*` credentials and either `GITHUB_WEBHOOK_SECRET`
  or `GITHUB_TOKEN`). Add `GITHUB_SETTINGS_SHEET_NAME` to the packager key list, the env table in
  `docs/integrations-and-config.md`, commented `.env.example` lines and the expected list in
  `test/deploy-package.test.js`. Document the new route in the HTTP endpoints table.

## D. Review fixes — `fix(sheets)` / `fix(server)`

1. **One bad row disables everything.** `readRegistry` throws on any blank or invalid row, so a row someone
   clears by hand in the Sheet stops all polling. Skip fully blank rows. For non-blank invalid or duplicate
   rows, keep loading the valid rows and keep polling them, show a dashboard warning naming the Sheet row
   numbers, and block add/remove (which rewrite the block) until the rows are fixed, so they are never
   silently deleted.
2. **Clear-then-write window.** `rewriteRepos` clears A2:E and then writes; a failure or restart between the
   two calls leaves an empty Sheet and loses every registration. Write the full block first
   (`A2:E{n+1}`), then clear only the leftover tail (`A{n+2}:E`). Keep the in-memory retry.
3. **Email posted into the group.** `sendTestAlert` puts the owner's email in the card title. Use a fixed
   title "Tin nhắn thử từ dashboard" and keep the requester only in the server log/dashboard response.

## Tests (offline, `node:test`)

Setup cards always render both with correct badges; events table has five columns, commit lines, "… và N
commit khác", draft/force-push labels, compare/commit links only for valid SHAs on github.com, escaping of
commit messages, and no sender column; settings API role matrix and same-origin check, validation, clear
to env fallback, owner-only exposure of the ID, Sheet and file persistence, load-before-first-send,
fail-closed writes on read error, group getter used by new sends and pending retries; packager accepts a
GitHub profile without the group ID and still rejects missing SeaTalk credentials or missing webhook
secret/token; registry tolerates blank rows, warns on invalid rows and blocks rewrites; write-then-clear
order; test alert title has no email. Keep `npm test` green.

## Docs

Update `docs/flows.md`, `docs/gotchas.md` (create the `GitHubSettings` tab; env fallback precedence;
blank/invalid row handling), `docs/architecture.md`, `docs/integrations-and-config.md`, `docs/testing.md`,
`AGENTS.md` and the Vietnamese setup section of `README.md`.

## Final report

List commits, test totals, any deviation with reasons, and what remains unverified on the deployed
server: Sheet writes to the new tab, the group setting surviving a fresh ZIP deploy, SeaTalk delivery to
the new group, and whether SeaTalk accepted the redirect buttons (`alertForm` from "Gửi alert thử").

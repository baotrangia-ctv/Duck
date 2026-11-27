# Codex prompt: GitHub PR polling mode

Paste everything below the line into Codex, run from `D:\Craftland\BotChat`.

Context: the deployed Demo System gateway (APISIX) answers GitHub's `POST /webhook/github` with an
HTML 403 before the request reaches Node, so the webhook mode cannot receive events. Polling only
needs outbound HTTPS from the server to `api.github.com`.

---

You are adding a polling detector to the existing GitHub PR alert feature in this repository.

1. Read first: `AGENTS.md`, `src/AGENTS.md`, `test/AGENTS.md`, `docs/INDEX.md`, `docs/git-workflow.md`,
   `docs/testing.md`, `docs/gotchas.md` (section "GitHub PR alerts…"), the "GitHub PR alerts" section of
   `docs/flows.md`, and the current code: `src/github-webhook.js`, `src/github-repos.js`,
   `src/github-watch.js`, the GitHub wiring in `server.js`, `public/app.js` (GitHub tab), `public/index.html`,
   `test/github-watch.test.js`, `test/deploy-package.test.js`, and
   `.agents/skills/deploy-duck/scripts/build-demo-zip.ps1`. For the prior design (baseline, cursor,
   at-least-once), you may read `D:\Craftland\_Users\GithubPR\PRWatcher\docs\PLAN.md` and
   `prwatcher/detector.py` read-only; do not modify that project.

2. Git rules (authorized for this task):
   - Run `git branch --show-current` and `git status --short` first. Work on `master` only; if not on master,
     stop and ask. Leave pre-existing unrelated changes unstaged.
   - Commit locally after each green work item. Stage explicit paths only, inspect
     `git diff --cached --stat` and `git diff --cached`, run `npm test`, commit with Conventional Commits
     (scope `server`, `seatalk`, `dashboard` or `config`; this change is additive, not breaking), then
     inspect `git log -1 --stat`.
   - NEVER push, open a PR, switch/create branches, amend, rebase, hard-reset, bypass hooks or change git config.

3. Safety:
   - Do not read, print or commit `.env`, `.auth/`, `.oauth/`, `.data/` or any key/token. Use `.env.example`
     for names. Never log, broadcast, return from an API, or include in an error message the GitHub token.
   - Tests are offline: inject `fetchImpl` and a clock; never call api.github.com or SeaTalk, never start the
     server with real credentials, and never start real timers in tests.

4. Behavior to implement
   - **Mode selection.** Webhook mode stays exactly as it is (enabled by `GITHUB_WEBHOOK_SECRET`). Polling is
     enabled when `GITHUB_TOKEN` is set. Both may run together. Alerts still go only to
     `GITHUB_ALERT_SEATALK_GROUP_ID` through the dedicated `GITHUB_SEATALK_*` client; never fall back to Tasks.
     Server startup log: say which modes are enabled; with neither, "GitHub PR alerts: disabled".
   - **New env (all optional):** `GITHUB_TOKEN`; `GITHUB_POLL_INTERVAL_SECONDS` (default 120, clamp to
     minimum 60, maximum 3600); `GITHUB_POLL_STATE_PATH` (default `.data/github-poll-state.json`);
     `GITHUB_API_BASE_URL` (default `https://api.github.com`, for tests and GitHub Enterprise);
     `GITHUB_WATCH_REPOS` (comma-separated `owner/name` seed list, see below).
   - **New module** `src/github-poller.js` (pure logic + injected `fetchImpl`, `now`, `setTimer`), wired in
     `server.js`. Reuse `classify`-equivalent alert shape, `githubAlertId`, `buildGithubPrAlertMessage` and the
     watcher's event list/broadcast so dashboard records look the same; add `source: "webhook" | "poll"`.
     Refactor `github-watch.js` minimally to expose a shared "record + dedupe + send alert" path instead of
     duplicating it.
   - **GitHub requests:** headers `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`,
     `X-GitHub-Api-Version: 2022-11-28`, and a generic `User-Agent: craftland-duck-pr-poller`. Per-request
     timeout 15 s (`AbortSignal.timeout`). List open PRs with
     `GET /repos/{owner}/{repo}/pulls?state=open&per_page=100&sort=created&direction=desc`, following the
     `Link: rel="next"` header up to 3 pages (300 PRs); if more exist, mark the repo status `truncated` and
     still process what was read. Send `If-None-Match` with the stored ETag of page 1; on 304 skip the repo
     (no change). For a head change use `GET /repos/{owner}/{repo}/compare/{oldSha}...{newSha}` to list new
     commits: status `ahead` = normal push; anything else (`diverged`, `behind`, 404 because the old SHA is
     gone) = force push, show at most the last 20 commits with `truncated` when cut. Commit info in the card:
     short SHA + first line of message (trimmed, max 100 chars) + author login, at most 5 lines, then
     "… và N commit khác".
   - **Detection and state (per repo, persisted):** `{ initialized, etag, prs: { "<number>": headSha },
     lastPollAt, lastError, truncated }`. Write the state file atomically (temp + rename), like
     `github-repos.js`. If the file is unreadable, do not overwrite it; show the error on the dashboard and
     skip polling until fixed.
     - First successful poll of a repo (new registration or no state) = **baseline**: store all open PRs,
       send **no** alerts.
     - PR number not in state → `PR_OPENED`. Same number, different head SHA → `PR_UPDATED`
       (`beforeSha` = stored SHA). PR missing from the open list → delete it from state (closed/merged).
       A PR that is closed then reopened later is detected as `PR_OPENED` again; that is acceptable.
     - Drafts are included and marked "(draft)", matching webhook mode.
     - **At-least-once:** advance a PR's stored SHA only after its alert was sent (or deduped by alert ID).
       If the alert is `not_configured` or the SeaTalk send fails, keep the old SHA so the next cycle retries;
       record the failure on the event. Persist state after each repo.
     - Alert IDs are the same `sha1(repo|number|type|headSha)` as webhook mode, so running both modes never
       double-alerts within one process.
   - **Scheduling:** `start()` / `stop()`; one cycle at a time (skip a tick if the previous cycle is still
     running); repos polled sequentially, never concurrently; a failure in one repo does not stop others.
     First cycle ~10 s after startup. `stop()` is called on SIGINT.
   - **Rate limits and errors:**
     - Read `X-RateLimit-Remaining` / `X-RateLimit-Reset` / `Retry-After`. On 403/429 with remaining 0 or a
       `Retry-After`, pause all polling until reset (+5 s jitter) and show "Bị giới hạn GitHub API đến HH:mm".
     - 401: mark the token invalid on the dashboard ("GITHUB_TOKEN không hợp lệ hoặc đã hết hạn") and stop
       polling until restart; no retry storm.
     - 404 for a repo: per-repo error "Không truy cập được repo (sai tên hoặc token chưa được cấp quyền)".
     - Network/5xx/timeout: per-repo error; retry next cycle; no immediate retry loop.
     - Error text must never contain the token or full request headers.
   - **Registration check:** when polling is enabled, `POST /api/github/repos` first calls
     `GET /repos/{owner}/{repo}` with the token; on 404/401 return a Vietnamese 400 error and do not register.
     Store the canonical `full_name` returned by GitHub. Keep the 200-repo cap but warn in docs that
     ~30 repos at 120 s is the comfortable range.
   - **Seed list:** `GITHUB_WATCH_REPOS` entries are always watched, merged with the file registry, shown with
     a "từ cấu hình" label, and cannot be removed from the dashboard (DELETE returns 400 with a Vietnamese
     reason). Purpose: registrations survive a fresh ZIP deploy where `.data/` is empty.
   - **Dashboard GitHub tab (Vietnamese copy):** show the active mode(s); status checks become
     mode-aware (webhook secret is not an error when polling is active, and vice versa); per repo show
     "Lần poll gần nhất", "Đang tạo baseline" before the first successful poll, and the last error;
     show the next poll time and rate-limit pause. Show the webhook setup steps only when webhook mode is on;
     otherwise show polling setup steps (PAT, permissions, register repo, wait for baseline). Keep all
     GitHub-provided text escaped and links restricted to `https://github.com/`.
   - **Config inventory (tests enforce this):** every `process.env.X` read by `server.js` must appear in the
     table in `docs/integrations-and-config.md` (before "## Environment maintenance"). Add the new names to
     the packager key list in `build-demo-zip.ps1`. Change the packager GitHub gate: when any GitHub key is
     set, require the group ID and the dedicated SeaTalk credentials, plus **either** `GITHUB_WEBHOOK_SECRET`
     **or** `GITHUB_TOKEN`. Add commented names to `.env.example` and update the expected list in
     `test/deploy-package.test.js`.

5. Tests (node:test, offline) in a new `test/github-poller.test.js`, plus updates to existing suites:
   baseline sends nothing; new PR → one `PR_OPENED`; head change → `PR_UPDATED` with compare commits;
   force push (`diverged` and compare 404); closed PR removed from state; 304 with ETag makes no further
   calls; pagination stops at 3 pages and sets `truncated`; send failure keeps the old SHA and retries next
   cycle without duplicating after success; webhook + poll for the same head alert once; 401 stops polling;
   403 rate limit pauses until reset; 404 per-repo error; overlapping tick is skipped; state persists across
   a new poller instance; unreadable state file is not overwritten; registration access check; seed repos
   cannot be deleted; token never appears in events, status, logs or errors; packager gate accepts
   token-only and rejects missing group/SeaTalk credentials; dashboard renders mode-aware status and escapes
   text. Run `npm test` and keep everything green.

6. Docs (English): update `docs/flows.md` (polling flow and limits), `docs/gotchas.md` (latency, missed
   open-and-close between polls, baseline after state loss, rate limits, outbound access requirement,
   token expiry/rotation, fine-grained token must list each repo), `docs/integrations-and-config.md`
   (env + routes), `docs/architecture.md` (state table and timer), `docs/INDEX.md`, `docs/testing.md`,
   `AGENTS.md` repo map/architecture line, and the Vietnamese setup section in `README.md`.

7. Final report: list commits, test totals, what is not verified (real GitHub API, Demo System outbound
   access to api.github.com, real SeaTalk group delivery), and any deviation from this prompt with reasons.

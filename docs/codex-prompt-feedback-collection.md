# Codex prompt: implement Feedback Collection

Paste everything below the line into Codex, run from `D:\Craftland\BotChat`.

---

You are implementing an approved plan in the repository at the current directory.

1. Read `AGENTS.md`, `docs/INDEX.md`, `docs/git-workflow.md`, `docs/testing.md`, `docs/gotchas.md`, and then
   **`docs/feedback-collection-plan.md` — the source of truth**. Also read `src/AGENTS.md` and `rules/AGENTS.md`.
   If the plan conflicts with a general instruction here, the plan wins; if it conflicts with AGENTS.md safety rules, stop and report.

2. Git rules (explicitly authorized by the owner for this task):
   - Run `git branch --show-current` and `git status --short` first. Work on `master` only; if not on master, stop and ask.
   - Commit locally after each completed, green work item, in the order in plan section 8. Stage explicit paths only,
     inspect `git diff --cached --stat` and `git diff --cached`, run `npm test` (and `npm run eval:extract -- --provider rules`
     when extraction/deadline changed), commit with Conventional Commits, then inspect `git log -1 --stat`.
   - NEVER push, open a PR, create/rename/switch branches, amend, rebase, hard-reset, bypass hooks, or change git config.
   - Leave `docs/reminder-feature-plan.md` (pre-existing, untracked) unstaged. Do not commit failed work.

3. Safety:
   - Do not read, print, or commit `.env`, `.auth/`, `.oauth/`, or any key. Use `.env.example` for variable names.
   - Make no external network calls and do not start the server with real credentials. Tests use fakes only.
   - The new SeaTalk bot, its app credentials and the new Google Sheet do not exist yet. Implement with empty values /
     graceful "not configured" behavior; do not invent credentials or IDs.

4. Scope (summarized; details in the plan):
   - A. Write task Deadline as `MM/DD/YYYY` everywhere it is produced or parsed (breaking: use `feat(deadline)!` and a
     `BREAKING CHANGE:` footer); chat input stays day-first.
   - B. Dashboard: two tabs (Tasks Assignment, Feedback Collection), records tagged by bot, Feedback table, per-tab status.
   - C. Multi-bot plumbing: per-bot context, `POST /feedback/callback`, `FEEDBACK_*` env, `.env.example`, packager.
   - D. Feedback flow: mention/DM → extract → confirmation card (Type buttons BUG / IMPROVEMENT / FEATURE REQUEST with the
     suggestion marked, plus Confirm) → append to the feedback Sheet. Columns: No, Name, Category, Created At (`MM/DD/YYYY`),
     Description, Reference (Image/Video) (`N/A` by default), Type, Priority (`P2`), Status (`OPEN`). Category is auto-suggested
     and not confirmed by the user. No thread listening, no reminders.
   - Add `feedback` to the allowed commit scopes in AGENTS.md and docs/git-workflow.md.

5. Quality bar: preserve the Tasks bot behavior (except the deadline format); keep modules small with the dependency direction
   described in `src/AGENTS.md`; all bot copy in Vietnamese, docs in English; add/adjust tests and fixtures as the plan lists;
   keep rules files, extractor, prompt examples, fixtures and tests aligned.

6. Finish with a **config handoff report** exactly as described in plan section 9 (what to fill in `.env`, SeaTalk app setup,
   Sheet header/sharing/date format, deploy steps, anything unverified), plus a list of commits made and the final
   `npm test` result. If any check failed or step was skipped, say so plainly.

# Documentation and module index

## Reading order for a new agent

1. Read [the root agent guide](../AGENTS.md) for commands, conventions, and task lookup.
2. Read [architecture](architecture.md) for module boundaries, process state, and concurrency.
3. Read [flows](flows.md) for callback, confirmation, update, service-account, login, and dashboard behavior.
4. Read [extraction](extraction.md) before changing PIC, deadline, priority, prompt, or fixtures.
5. Read [integrations and config](integrations-and-config.md) before touching APIs or credentials.
6. Use [testing](testing.md), [gotchas](gotchas.md), and [git workflow](git-workflow.md) while changing code.

## Documents

| Document | Purpose | Read when |
|---|---|---|
| [../AGENTS.md](../AGENTS.md) | Primary Codex instructions and concise repo guide | Starting any task |
| [../CLAUDE.md](../CLAUDE.md) | Imports AGENTS.md and adds Claude Code notes | Starting Claude Code |
| [INDEX.md](INDEX.md) | Navigation hub, reading order, and glossary | Finding any document or module |
| [architecture.md](architecture.md) | Dependency direction, process state, and race guards | Changing server orchestration or state |
| [flows.md](flows.md) | End-to-end behavior and callback values | Changing a user-facing flow |
| [extraction.md](extraction.md) | Provider selection, precedence, dates, and fixtures | Changing task extraction |
| [integrations-and-config.md](integrations-and-config.md) | Per-bot environment inventory, legacy migration table, endpoints, SeaTalk and Google contracts | Changing configuration or integrations |
| [testing.md](testing.md) | Test commands, suites, fakes, and coverage gaps | Before and after code changes |
| [gotchas.md](gotchas.md) | High-impact traps and known source/spec mismatches | Before implementation or deployment |
| [git-workflow.md](git-workflow.md) | Binding branch, commit, and pre-commit rules | Before every commit |
| [Deployment skill](../.agents/skills/deploy-duck/SKILL.md) | Demo System ZIP packaging, complete configuration preflight, integration diagnostics | Deploying or diagnosing the hosted bot |
| [New-device setup](../.agents/skills/deploy-duck/references/new-device.md) | Minimal env, credential recovery, allowlist/key/session bootstrap | Moving to another machine or restoring missing configuration |
| [feedback-config-handoff.md](feedback-config-handoff.md) | Owner setup, date migration and offline verification limits | Enabling Feedback Collection |
| [feedback-collection-plan.md](feedback-collection-plan.md) | Approved implementation contract and commit sequence | Reviewing scope |
| [codex-prompt-agent-docs.md](codex-prompt-agent-docs.md) | Authoring prompt for this documentation set | Revising the agent-doc requirements |
| [../src/AGENTS.md](../src/AGENTS.md) and [../src/CLAUDE.md](../src/CLAUDE.md) | Source-module local rules and Claude import | Changing src modules |
| [../rules/AGENTS.md](../rules/AGENTS.md) and [../rules/CLAUDE.md](../rules/CLAUDE.md) | Extraction policy editing rules and Claude import | Changing rules/*.md |
| [../test/AGENTS.md](../test/AGENTS.md) and [../test/CLAUDE.md](../test/CLAUDE.md) | Test conventions and Claude import | Changing tests or fixtures |
| [../README.md](../README.md) | Vietnamese local setup and product behavior notes | Checking setup and user-facing behavior |

## Source and support modules

| Path | Purpose | Key exports / entry points | Read when |
|---|---|---|---|
| [../server.js](../server.js) | HTTP server, routes, in-memory orchestration | handleWebhook, processTask, confirmTask, createServer handler | Changing routes or end-to-end behavior |
| [../src/task-extractor.js](../src/task-extractor.js) | Rules, hints, LLM requests, date and field resolution | createTaskExtractor, normalizeDeadline, extractPayloadHints, parseTaskFields | Changing extraction |
| [../src/seatalk.js](../src/seatalk.js) | SeaTalk client and outbound text/card shapes | SeaTalkClient, buildConfirmationMessage, buildTaskClarificationMessage | Changing SeaTalk messages |
| [../src/feedback-flow.js](../src/feedback-flow.js) | Independent feedback lifecycle and sender-only callbacks | createFeedbackFlow | Changing feedback orchestration |
| [../src/feedback-extractor.js](../src/feedback-extractor.js) | Rules and optional provider feedback classifier | createFeedbackExtractor | Changing feedback fields |
| [../src/feedback-card.js](../src/feedback-card.js), [feedback-routing.js](../src/feedback-routing.js) | Feedback cards and fb: grammar | buildFeedbackCard, parseFeedbackButtonValue | Changing feedback buttons |
| [../src/feedback-sheets.js](../src/feedback-sheets.js), [sheets-client.js](../src/sheets-client.js) | Feedback rows and shared Sheet transport/queue | FeedbackSheetsClient, SheetsClient | Changing Sheet behavior |
| [../src/env-names.js](../src/env-names.js) | Bot-prefixed configuration and legacy migration | resolveEnvNames | Changing runtime or deployment environment names |
| [../src/sheet-text.js](../src/sheet-text.js) | USER_ENTERED literal text protection | literalSheetText | Changing Sheet row builders |
| [../src/google-sheets.js](../src/google-sheets.js) | Google Sheets REST calls and row conversion/search | GoogleSheetsClient, buildTaskRow | Changing Sheets |
| [../src/google-service-account.js](../src/google-service-account.js) | Service-account key loading and cached signed-token requests | GoogleServiceAccountTokenProvider | Changing Sheets credentials |
| [../src/allowlist.js](../src/allowlist.js) | Reloadable owner/viewer allowlist | createAllowlist | Changing dashboard access |
| [../src/session.js](../src/session.js) | Signed sliding session cookies and secret persistence | createSessionManager | Changing dashboard sessions |
| [../src/google-login.js](../src/google-login.js) | State-bound Google login and verified-email allowlisting | createGoogleLogin | Changing login flow |
| [../src/github-webhook.js](../src/github-webhook.js) | GitHub signature check, repo-name normalization, pull_request classification | verifyGithubSignature, classifyGithubDelivery, normalizeRepoName | Changing which GitHub events alert |
| [../src/github-repos.js](../src/github-repos.js) | Persisted registered-repo list | createGithubRepoRegistry | Changing repo registration storage |
| [../src/github-poller.js](../src/github-poller.js) | Outbound polling, baseline/cursors, rate limits and timer | createGithubPoller | Changing polling detection or persistence |
| [../src/github-watch.js](../src/github-watch.js) | Webhook handling, shared delivery/dedupe, event history and SeaTalk card | createGithubWatcher, buildGithubPrAlertMessage | Changing GitHub PR alert behavior |
| [../src/access-control.js](../src/access-control.js) | Route-role policy and request-origin checks | authorizeRequest | Changing access policy |
| [../src/thread-sessions.js](../src/thread-sessions.js) | Thread tasks and clarification routing | createThreadSession, resolveTaskRoute, reopenTaskForConfirmation | Changing thread task behavior |
| [../src/confirmation-auth.js](../src/confirmation-auth.js) | Creator, PIC, and clicker authorization | isConfirmationClickAuthorized, isTaskMessageUpdateAuthorized | Changing permissions |
| [../src/confirmation-routing.js](../src/confirmation-routing.js) | SeaTalk callback value parser | parseConfirmationButtonValue | Changing interactive buttons |
| [../src/task-acknowledgement.js](../src/task-acknowledgement.js) | PIC-only Sheet-backed task acknowledgement | handleTaskAcknowledgement | Changing the TODO → IN PROGRESS flow |
| [../src/sheet-task-updates.js](../src/sheet-task-updates.js) | Natural-language intent and row conversion/matching | detectTaskIntent, extractRequestedStatus, findMatchingSheetTasks | Changing Phase 2 update parsing |
| [../rules/PIC_POLICY.md](../rules/PIC_POLICY.md) | PIC policy injected into the extraction prompt | — | Changing assignment interpretation |
| [../rules/DEADLINE_POLICY.md](../rules/DEADLINE_POLICY.md) | Deadline policy injected into the extraction prompt | — | Changing date interpretation |
| [../rules/TASK_PRIORITY_POLICY.md](../rules/TASK_PRIORITY_POLICY.md) | Priority policy injected into the extraction prompt | — | Changing priority interpretation |
| [../test/task-extractor.test.js](../test/task-extractor.test.js) | Extraction, date, prompt, card, auth, and client tests | node:test cases | Changing extractor or card behavior |
| [../test/sheet-task-updates.test.js](../test/sheet-task-updates.test.js) | Update intent, row matching, and PIC update authorization | node:test cases | Changing Sheet updates |
| [../test/thread-sessions.test.js](../test/thread-sessions.test.js) | Thread routing, clarification, and card limits | node:test cases | Changing sessions or clarification |
| [../test/fixtures/extraction-cases.json](../test/fixtures/extraction-cases.json) | Rule-evaluator expectations (75 cases currently) | message, deadline, priority, task | Changing extraction behavior |
| [../test/eval-extract](../test/eval-extract) | Fixture evaluator CLI | --provider, --reference-date, --details | Measuring extraction changes |
| [../public/app.js](../public/app.js) | Dashboard rendering and SSE handling | EventSource /api/stream | Changing dashboard behavior |
| [../public/login.html](../public/login.html) | Self-contained public Google sign-in page | — | Changing login UI |
| [../public/index.html](../public/index.html) | Dashboard structure | — | Changing dashboard controls or markup |
| [../public/styles.css](../public/styles.css) | Dashboard presentation | — | Changing dashboard appearance |
| [../package.json](../package.json) | Scripts and ESM package metadata | start, dev, test, eval:extract | Changing commands or dependencies |
| [../.env.example](../.env.example) | Documented environment variable names and sample defaults | — | Changing configuration |

## Glossary

| Term | Meaning in this repo |
|---|---|
| PIC | Person in Charge: the assignee. Sheet PIC is an email; SeaTalk DMs use the PIC employee_code when available. |
| Draft | An in-memory, not-yet-confirmed task in a thread session. draftId identifies the callback; shortId is the thread-local display number. |
| Thread session | Process-local task collection keyed by group/thread or direct-chat identity; it holds tasks and pending clarifications. |
| Clarification | A card asking whether an unquoted message starts a new task or revises one of up to five recent tasks. |
| Quote / quoted message | SeaTalk quotedMessageId used to find a task source, confirmation, assignment, or remembered Sheet-related message. |
| Sheet Task ID | Numeric ID in Google Sheet column A, generated as max(ID)+1. It is different from a thread-local shortId. |
| employee_code | SeaTalk identity used by single-chat sends and, when available, PIC notification routing. |
| Reference date | Calendar date used to resolve relative deadlines; runtime uses Asia/Ho_Chi_Minh. Evaluator defaults to 2026-10-22. |
| skipSheet | Internal demo-processing option passed by /api/test-message; extraction runs while outbound confirmation is suppressed and Sheet status is marked skipped. |
| P0 / P1 / P2 | Urgent / important / normal priority values written to the Sheet. |
| Confirmation card | SeaTalk interactive_message showing a draft with priority/deadline quick picks and a Confirm callback. |
| Assignment notification | Direct SeaTalk message to the PIC after a successful Sheet write. |

No-PIC routing: `src/message-intent.js` owns pure classification, filters and list formatting;
`src/no-pic-flow.js` owns bounded menus and injected read-only delivery.
`test/message-intent.test.js` covers classification/filter/calendar tables;
`test/server-intent.test.js` runs actual server orchestration/webhook functions with offline
SeaTalk/Sheets fakes, menu identity/expiry/cap, list read path, mention gate and unchanged routes.

- `src/creator-notification.js` — shared acknowledgement/DONE Creator recipient resolution and best-effort DM.

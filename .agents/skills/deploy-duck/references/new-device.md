# New-device setup and recovery

Use this before the first deployment from a new machine or whenever configuration files are missing.
Do not deploy a partial configuration. A clean Git clone intentionally contains neither secrets
nor the allowlist/session/key files. Automation cannot reconstruct a lost private key or decide
who should be an owner; collect the missing inputs together, not one deployment failure at a time.

## Prepare local files without overwriting existing configuration

Requirements: Node.js 18+, Git, PowerShell for ZIP packaging, Garena MCP access and permission
to use the intended Google/SeaTalk apps. If a tool or authenticated session is absent, state
the exact missing access; do not substitute a different app or cloud project.

Run from the repository root, using owner emails explicitly supplied/approved by the user:

```powershell
node .agents/skills/deploy-duck/scripts/prepare-device.js --owner owner@your-company.com
```

If the existing service-account key has been securely transferred/downloaded to this machine:

```powershell
node .agents/skills/deploy-duck/scripts/prepare-device.js --owner owner@your-company.com --service-account "C:/secure/location/existing-key.json"
```

Repeat `--owner` for multiple approved owners. The helper creates only missing `.env` (from
the minimal example), `.auth/allowlist.json`, and a random `.auth/session-secret`; it validates
and installs the explicitly selected key when the destination is absent. It never overwrites
existing files, performs cloud operations or emits credential values. Without an approved owner,
the generated empty allowlist deliberately blocks deployment until the user supplies real emails.
Its output lists missing input names; file readiness is not proof of live integration access.

For a migration, securely restore the existing allowlist and session secret **before** running
the helper when they are available. The existing allowlist is authoritative: do not silently add
new emails. A freshly generated session secret signs users out on the next replacement; reusing
the production secret preserves sessions. A new device does not require rotating external keys.
Never store credential-bearing backups in Git or a public artifact. `.oauth/` and
`GOOGLE_OAUTH_TOKEN_PATH` are obsolete; do not recreate them.

## Where each input comes from

| Input | Recover or configure it |
|---|---|
| SeaTalk App ID / App Secret | Log in to [SeaTalk apps](https://open.seatalk.io/company/1007/apps), select the existing Duck_Test app, Basic Info & Credentials. Verify its ID matches the intended bot; do not reset its secret just to migrate devices |
| SeaTalk signing secret | Same app, Event Callback. Reuse the configured secret and confirm callback `https://craftland-duck.demo.ved.com.vn/callback` |
| SeaTalk API permissions | Scopes & Permission: Get Employee Code with Email, Send Message to Bot User, Send Message to Group Chat, Update Message. Check PIC Service Scope; lookup permission does not grant DM permission. Broadening scopes requires approval at the actual action |
| Google OAuth ID / Secret | Existing Google Cloud project, APIs & Services -> Credentials -> the existing **Web application** OAuth client. Recover from the approved secret store/client configuration. If a secret is unavailable, use Google's supported credential workflow with authorization; do not silently replace the client |
| OAuth callback | Register `https://craftland-duck.demo.ved.com.vn/auth/google/callback` exactly in that client's Authorized redirect URIs. For local dashboard work, separately register/set `http://localhost:3030/auth/google/callback`; deployment packaging still uses HTTPS |
| Spreadsheet ID / tab | Existing intended spreadsheet URL and actual tab name. Verify metadata and preserve A-I; do not create a new Sheet as a workaround |
| Service-account JSON key | Prefer the existing key from an approved secret store or securely transferred file. The intended existing account is Duck (`duck-2279@peerless-garage-509009-d3.iam.gserviceaccount.com`) in project `peerless-garage-509009-d3`. Check identity before installing. If searching Downloads, narrow filenames by this project/key identity; never dump or scan unrelated credentials |
| Missing private key everywhere | Google Cloud -> IAM & Admin -> Service Accounts -> intended existing Duck account -> Keys -> Add key -> Create new key -> JSON. An old private key cannot be downloaded again. Prepare the exact account/action for approval before creating a key; honor organizational restrictions, never disable them. Save the downloaded file as `.auth/google-service-account.json`; never paste it in chat |
| Sheet access | Enable Sheets API in the intended Google project if needed. The Sheet must be shared with the key's `client_email` with appropriate access (Editor for writes). Verify existing sharing before proposing changes; do not grant project-wide Editor just for Sheets |
| Allowlist | Restore the approved `.auth/allowlist.json` with `owners` and `viewers` arrays, or ask for intended emails/roles once and create it. Do not use `owner@example.com` or infer ownership from a Git author/browser account |
| Session secret | Restore the production `AUTH_SESSION_SECRET` or `.auth/session-secret` securely if available; otherwise the helper creates 32 random bytes encoded as hex and reports the migration consequence |
| Optional LLM provider | Current minimal profile uses `TASK_EXTRACTOR=rules`. If the user selects Chatflow, add `CHATFLOW_API_URL` and `CHATFLOW_API_TOKEN`; Compass needs `COMPASS_API_KEY` plus any intentional URL/model override. Do not ship unrelated provider credentials |

References: [Google service-account keys](https://docs.cloud.google.com/iam/docs/keys-create-delete),
[OAuth client credentials](https://developers.google.com/workspace/guides/create-credentials),
[OAuth Web flow/callback validation](https://developers.google.com/identity/protocols/oauth2/web-server),
[SeaTalk employee-code API](https://open.seatalk.io/docs/get-employee-code-with-email).

## One preflight before replacing the running app

1. Fill all required fields in `.env` privately; keep the production provider and write flag deliberate.
2. Validate approved allowlist roles, parse/import the real private key and confirm account identity.
3. Obtain a SeaTalk token, read the intended Sheet metadata/tab, and look up the PIC codes needed by
   the intended workflow. Use read-only operations; never send reminders or write a row just to test.
4. Check callback/OAuth URIs and app permissions. Missing login, API permission or private keys are
   dependencies requiring user/cloud access, not values the agent can invent. Ask one consolidated
   question for all unresolved inputs; do not repeatedly redeploy while any dependency is missing.
5. Build with `build-demo-zip.ps1 -Extractor rules` (or the explicitly selected provider), then
   continue the main skill's upload/deploy/verification steps. Restore the complete approved
   configuration on every ZIP replacement, including the session secret when preserving sessions.

Do not promise zero-interaction setup: password/2FA, cloud policy approval, key creation and
permission expansion can require the human. Automate the remaining preparation and deployment.

Tasks configuration uses `TASKS_SEATALK_*` / `TASKS_GOOGLE_SHEETS_*`; `TASK_EXTRACTOR` stays unchanged. Feedback uses its own `FEEDBACK_*` credentials, optional `FEEDBACK_SEATALK_ACCESS_TOKEN`, and `FEEDBACK_GOOGLE_SHEETS_RANGE` (default `A:I`). Legacy Tasks names remain accepted only through `src/env-names.js` with one names-only warning; new names take precedence and ZIPs emit only new names. Shared provider, service-account, OAuth/auth and `SEATALK_API_BASE_URL` settings remain unprefixed. See `docs/integrations-and-config.md` for the migration table.

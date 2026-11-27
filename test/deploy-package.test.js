import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";

import { LEGACY_ENV_NAMES } from "../src/env-names.js";

const windows = process.platform === "win32";
const script = resolve(".agents/skills/deploy-duck/scripts/build-demo-zip.ps1");
const runtimeKeys = [...readFileSync("server.js", "utf8").matchAll(/(?:process\.env|runtimeEnv)\.([A-Z_][A-Z0-9_]*)/g)].map((match) => match[1]);

function cleanup(root) {
  const target = resolve(root);
  assert.ok(target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith("duck-package-test-"));
  rmSync(target, { recursive: true, force: true });
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "duck-package-test-"));
  mkdirSync(join(root, "credentials"));
  mkdirSync(join(root, ".auth"));
  writeFileSync(join(root, "credentials/access.json"), JSON.stringify({ owners: ["owner@example.com"], viewers: [] }));
  writeFileSync(join(root, "credentials/sheets.json"), JSON.stringify({
    client_email: "fake@example.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----\nOFFLINE_FIXTURE_ONLY\n-----END PRIVATE KEY-----\n",
    token_uri: "https://oauth2.googleapis.com/token",
  }));
  writeFileSync(join(root, ".auth/session-secret"), "offline-persisted-session-secret");
  writeFileSync(join(root, ".auth/unrelated-key.json"), "must-not-ship");
  const lines = [
    "TASKS_SEATALK_SIGNING_SECRET=offline-signing-secret", "TASKS_SEATALK_APP_ID=offline-app-id", "TASKS_SEATALK_APP_SECRET=offline-app-secret",
    "TASKS_SEATALK_ACCESS_TOKEN=offline-stale-token", "GOOGLE_OAUTH_CLIENT_ID=offline-client", "GOOGLE_OAUTH_CLIENT_SECRET=offline-oauth-secret",
    "TASKS_GOOGLE_SHEETS_SPREADSHEET_ID=offline-sheet", "TASKS_GOOGLE_SHEETS_WRITE_ENABLED=false", "TASKS_GOOGLE_SHEETS_SHEET_NAME=Tasks",
    "GOOGLE_SERVICE_ACCOUNT_KEY_PATH=credentials/sheets.json", "AUTH_ALLOWLIST_PATH=credentials/access.json",
    "CHATFLOW_API_URL=https://example.invalid/extract", "CHATFLOW_API_TOKEN=offline-chatflow-secret",
    "COMPASS_API_KEY=offline-compass-secret", "GOOGLE_OAUTH_TOKEN_PATH=retired-token-path",
    "GOOGLE_OAUTH_REDIRECT_URI=http://localhost:3030/auth/google/callback",
  ];
  writeFileSync(join(root, ".env"), lines.join("\n") + "\n");
  // Exercise the real clean-revision guard without depending on the developer's worktree.
  const repo = join(root, "source");
  const fixtureScript = join(repo, ".agents/skills/deploy-duck/scripts/build-demo-zip.ps1");
  mkdirSync(dirname(fixtureScript), { recursive: true });
  writeFileSync(fixtureScript, readFileSync(script));
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src/env-names.js"), readFileSync("src/env-names.js"));
  for (const path of ["server.js", "package.json", "src/fixture.js", "rules/fixture.md", "public/index.html"]) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), path === "package.json" ? '{"type":"module"}\n' : "offline source fixture\n");
  }
  const git = (args) => {
    const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  git(["init", "--initial-branch=master"]);
  git(["add", "server.js", "package.json", "src", "rules", "public"]);
  git(["-c", "user.name=Offline Test", "-c", "user.email=offline@example.invalid", "commit", "-m", "test: create offline fixture"]);
  return { root, repo, script: fixtureScript, zip: join(root, "deploy.zip") };
}

function build(context, extra = []) {
  const env = { ...process.env };
  for (const key of [...runtimeKeys, ...Object.keys(LEGACY_ENV_NAMES)]) delete env[key];
  return spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", context.script,
    ...(extra.includes("-Extractor") ? [] : ["-Extractor", "rules"]), "-ConfigRoot", context.root, "-OutputZip", context.zip, ...extra], { encoding: "utf8", env });
}

function inspect(zipPath) {
  const command = [
    "Add-Type -AssemblyName System.IO.Compression.FileSystem",
    "Add-Type -AssemblyName System.IO.Compression",
    "$zip = [System.IO.Compression.ZipFile]::OpenRead($env:DUCK_TEST_ARCHIVE)",
    "try { $reader = [System.IO.StreamReader]::new($zip.GetEntry('.env').Open()); try { $content = $reader.ReadToEnd() } finally { $reader.Dispose() }; [pscustomobject]@{ entries = @($zip.Entries | ForEach-Object { $_.FullName }); env = $content } | ConvertTo-Json -Compress } finally { $zip.Dispose() }",
  ].join("\n");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", env: { ...process.env, DUCK_TEST_ARCHIVE: zipPath } });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("deployment ZIP carries all selected integration inputs, portable auth files and committed source without unrelated secrets", { skip: !windows }, () => {
  const context = fixture();
  try {
    const original = readFileSync(join(context.root, ".env"), "utf8");
    const result = build(context);
    assert.equal(result.status, 0, result.stderr);
    const metadata = JSON.parse(result.stdout);
    assert.equal(metadata.resolvedExtractor, "rules");
    assert.equal(metadata.seaTalkMode, "app_credentials");
    assert.equal(metadata.sessionContinuity, "persisted_file");
    assert.deepEqual(metadata.omittedUnknownVariableNames, ["GOOGLE_OAUTH_TOKEN_PATH"]);
    assert.doesNotMatch(result.stdout + result.stderr, /offline-app-secret|offline-oauth-secret|offline-signing-secret/);
    const archive = inspect(context.zip);
    assert.ok(archive.entries.includes("server.js"));
    assert.deepEqual(archive.entries.filter((path) => path.startsWith(".auth/")).sort(), [".auth/allowlist.json", ".auth/google-service-account.json", ".auth/session-secret"]);
    assert.ok(!archive.entries.some((path) => /(^|\/)(?:test|docs|node_modules|\.git|\.oauth)\//.test(path)));
    assert.match(archive.env, /TASKS_SEATALK_APP_SECRET=offline-app-secret/);
    assert.match(archive.env, /GOOGLE_OAUTH_CLIENT_SECRET=offline-oauth-secret/);
    assert.match(archive.env, /TASKS_GOOGLE_SHEETS_SPREADSHEET_ID=offline-sheet/);
    assert.match(archive.env, /TASKS_GOOGLE_SHEETS_WRITE_ENABLED=false/);
    assert.match(archive.env, /HOST=0\.0\.0\.0/);
    assert.match(archive.env, /PORT=3000/);
    assert.match(archive.env, /AUTH_DISABLED=false/);
    assert.match(archive.env, /GOOGLE_OAUTH_REDIRECT_URI=https:\/\/craftland-duck\.demo\.ved\.com\.vn\/auth\/google\/callback/);
    assert.match(archive.env, /GOOGLE_SERVICE_ACCOUNT_KEY_PATH=\.auth\/google-service-account.json/);
    assert.doesNotMatch(archive.env, /TASKS_SEATALK_ACCESS_TOKEN|CHATFLOW_|COMPASS_|GOOGLE_OAUTH_TOKEN_PATH|credentials\//);
    assert.equal(readFileSync(join(context.root, ".env"), "utf8"), original);
  } finally { cleanup(context.root); }
});

test("deployment preflight rejects missing keys and unsafe public settings without leaving archives", { skip: !windows }, () => {
  for (const scenario of ["missing_key", "auth_disabled", "loopback", "provider_missing"]) {
    const context = fixture();
    try {
      let env = readFileSync(join(context.root, ".env"), "utf8");
      if (scenario === "missing_key") rmSync(join(context.root, "credentials/sheets.json"));
      if (scenario === "auth_disabled") env += "AUTH_DISABLED=true\n";
      if (scenario === "provider_missing") env = env.replace(/^CHATFLOW_API_TOKEN=.*\n/m, "");
      writeFileSync(join(context.root, ".env"), env);
      const args = scenario === "loopback" ? ["-PublicOrigin", "https://localhost"] : scenario === "provider_missing" ? ["-Extractor", "chatflow"] : [];
      const result = build(context, args);
      assert.notEqual(result.status, 0);
      const expected = { missing_key: /key file is missing/, auth_disabled: /AUTH_DISABLED=true/, loopback: /public HTTPS origin/, provider_missing: /Chatflow extractor is missing/ };
      assert.match(result.stderr, expected[scenario]);
      assert.equal(existsSync(context.zip), false);
      assert.doesNotMatch(result.stdout + result.stderr, /offline-app-secret|offline-oauth-secret|offline-signing-secret/);
    } finally { cleanup(context.root); }
  }
});

test("Chatflow packaging includes its selected credentials without shipping the other provider", { skip: !windows }, () => {
  const context = fixture();
  try {
    const result = build(context, ["-Extractor", "chatflow"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).resolvedExtractor, "chatflow");
    const archive = inspect(context.zip);
    assert.match(archive.env, /CHATFLOW_API_TOKEN=offline-chatflow-secret/);
    assert.match(archive.env, /TASK_EXTRACTOR=chatflow/);
    assert.doesNotMatch(archive.env, /COMPASS_/);
  } finally { cleanup(context.root); }
});

test("minimal environment example uses only supported variables and includes the deployment essentials", () => {
  const example = readFileSync(".env.example", "utf8");
  const names = [...example.matchAll(/^\s*(?:#\s*)?([A-Z_][A-Z0-9_]*)=/gm)].map((match) => match[1]);
  assert.ok(names.every((name) => runtimeKeys.includes(name)));
  assert.deepEqual(names.sort(), ["TASKS_SEATALK_APP_ID", "TASKS_SEATALK_APP_SECRET", "TASKS_SEATALK_SIGNING_SECRET", "TASK_EXTRACTOR", "TASKS_GOOGLE_SHEETS_SPREADSHEET_ID", "TASKS_GOOGLE_SHEETS_SHEET_NAME", "TASKS_GOOGLE_SHEETS_WRITE_ENABLED", "GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "GOOGLE_OAUTH_REDIRECT_URI", "FEEDBACK_SEATALK_APP_ID", "FEEDBACK_SEATALK_APP_SECRET", "FEEDBACK_SEATALK_SIGNING_SECRET", "FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID", "FEEDBACK_GOOGLE_SHEETS_SHEET_NAME", "FEEDBACK_GOOGLE_SHEETS_WRITE_ENABLED", "FEEDBACK_EXTRACTOR", "FEEDBACK_SEATALK_ACCESS_TOKEN", "FEEDBACK_GOOGLE_SHEETS_RANGE", "GITHUB_WEBHOOK_SECRET", "GITHUB_ALERT_SEATALK_GROUP_ID", "GITHUB_SEATALK_APP_ID", "GITHUB_SEATALK_APP_SECRET", "GITHUB_SEATALK_ACCESS_TOKEN", "GITHUB_REPOS_SPREADSHEET_ID", "GITHUB_REPOS_SHEET_NAME", "GITHUB_SETTINGS_SHEET_NAME", "GITHUB_TOKEN", "GITHUB_POLL_INTERVAL_SECONDS", "GITHUB_POLL_STATE_PATH", "GITHUB_API_BASE_URL", "GITHUB_WATCH_REPOS"].sort());
  assert.match(example, /^TASK_EXTRACTOR=rules$/m);
  const inventorySection = readFileSync("docs/integrations-and-config.md", "utf8").split("## Environment maintenance")[0];
  const inventory = [...inventorySection.matchAll(/^\| [^|]+ \| ([A-Z_][A-Z0-9_]*) \|/gm)].map((match) => match[1]);
  assert.deepEqual([...new Set(inventory)].sort(), [...new Set(runtimeKeys)].sort());
});

test("GitHub packaging includes only its dedicated credentials and rejects incomplete integration groups", { skip: !windows }, () => {
  for (const mode of ["app", "token", "poll", "missing-credentials", "missing-secret", "missing-group", "missing-poll-group", "missing-poll-credentials"]) {
    const context = fixture();
    try {
      const path = join(context.root, ".env");
      const github = {
        GITHUB_WEBHOOK_SECRET: "offline-github-webhook-secret",
        GITHUB_ALERT_SEATALK_GROUP_ID: "github-group",
        GITHUB_SETTINGS_SHEET_NAME: "CustomSettings",
        GITHUB_SEATALK_APP_ID: "github-app",
        GITHUB_SEATALK_APP_SECRET: "offline-github-app-secret",
        GITHUB_SEATALK_ACCESS_TOKEN: "offline-github-token",
      };
      if (mode.includes("poll")) {
        delete github.GITHUB_WEBHOOK_SECRET;
        github.GITHUB_TOKEN = "offline-github-pat";
      }
      if (mode === "token") delete github.GITHUB_SEATALK_APP_SECRET;
      if (mode === "missing-credentials" || mode === "missing-poll-credentials") {
        delete github.GITHUB_SEATALK_APP_SECRET;
        delete github.GITHUB_SEATALK_ACCESS_TOKEN;
      }
      if (mode === "missing-secret") delete github.GITHUB_WEBHOOK_SECRET;
      if (mode === "missing-group" || mode === "missing-poll-group") delete github.GITHUB_ALERT_SEATALK_GROUP_ID;
      const original = readFileSync(path, "utf8") + Object.entries(github).map(([key, value]) => `${key}=${value}\n`).join("");
      writeFileSync(path, original);
      const result = build(context);
      assert.doesNotMatch(result.stdout + result.stderr, /offline-github-(?:webhook-secret|app-secret|token|pat)/);
      assert.equal(readFileSync(path, "utf8"), original);
      if (mode.startsWith("missing-") && !mode.endsWith("group")) {
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /Missing optional GitHub group configuration/);
        assert.equal(existsSync(context.zip), false);
      } else {
        assert.equal(result.status, 0, result.stderr);
        assert.equal(JSON.parse(result.stdout).githubSeaTalkMode, ["app", "poll", "missing-group", "missing-poll-group"].includes(mode) ? "app_credentials" : "preissued_token");
        const archive = inspect(context.zip);
        assert.match(archive.env, /^GITHUB_SETTINGS_SHEET_NAME=CustomSettings$/m);
        if (mode.includes("poll")) {
          assert.match(archive.env, /^GITHUB_TOKEN=offline-github-pat$/m);
          assert.doesNotMatch(archive.env, /^GITHUB_WEBHOOK_SECRET=/m);
        } else assert.match(archive.env, /^GITHUB_WEBHOOK_SECRET=offline-github-webhook-secret$/m);
        if (mode.endsWith("group")) assert.doesNotMatch(archive.env, /^GITHUB_ALERT_SEATALK_GROUP_ID=/m);
        else assert.match(archive.env, /^GITHUB_ALERT_SEATALK_GROUP_ID=github-group$/m);
        assert.match(archive.env, /^TASKS_SEATALK_APP_SECRET=offline-app-secret$/m);
        if (["app", "poll", "missing-group", "missing-poll-group"].includes(mode)) {
          assert.match(archive.env, /^GITHUB_SEATALK_APP_ID=github-app$/m);
          assert.match(archive.env, /^GITHUB_SEATALK_APP_SECRET=offline-github-app-secret$/m);
          assert.doesNotMatch(archive.env, /^GITHUB_SEATALK_ACCESS_TOKEN=/m);
        } else {
          assert.match(archive.env, /^GITHUB_SEATALK_ACCESS_TOKEN=offline-github-token$/m);
          assert.doesNotMatch(archive.env, /^GITHUB_SEATALK_APP_(ID|SECRET)=/m);
        }
      }
    } finally { cleanup(context.root); }
  }
});

test("feedback packaging validates the optional group and retains selected provider settings", { skip: !windows }, () => {
  for (const complete of [false, true]) {
    const context = fixture();
    try {
      const path = join(context.root, ".env");
      writeFileSync(path, readFileSync(path, "utf8") + "FEEDBACK_SEATALK_APP_ID=feedback-fake\n" + (complete ? "FEEDBACK_SEATALK_APP_SECRET=feedback-secret\nFEEDBACK_SEATALK_SIGNING_SECRET=feedback-signing\nFEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID=feedback-sheet\nFEEDBACK_EXTRACTOR=chatflow\n" : ""));
      const result = build(context);
      if (!complete) {
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /Missing optional feedback group/);
        assert.equal(existsSync(context.zip), false);
      } else {
        assert.equal(result.status, 0, result.stderr);
        const archive = inspect(context.zip);
        assert.match(archive.env, /FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID=feedback-sheet/);
        assert.match(archive.env, /CHATFLOW_API_TOKEN=offline-chatflow-secret/);
        assert.match(archive.env, /TASK_EXTRACTOR=rules/);
      }
      assert.doesNotMatch(result.stdout + result.stderr, /feedback-secret|feedback-signing/);
    } finally { cleanup(context.root); }
  }
});


test("packaging accepts new-only, legacy-only and mixed names and emits only new names", { skip: !windows }, () => {
  for (const mode of ["new", "legacy", "mixed"]) {
    const context = fixture();
    try {
      const path = join(context.root, ".env");
      let content = readFileSync(path, "utf8");
      if (mode === "legacy") {
        for (const [legacy, name] of Object.entries(LEGACY_ENV_NAMES)) content = content.replaceAll(name + "=", legacy + "=");
      }
      if (mode === "mixed") content += "SEATALK_APP_SECRET=unused-private-secret\nGOOGLE_SHEETS_RANGE=A:I\n";
      writeFileSync(path, content);
      const result = build(context);
      assert.equal(result.status, 0, result.stderr);
      const archive = inspect(context.zip);
      assert.match(archive.env, /^TASKS_SEATALK_APP_SECRET=offline-app-secret$/m);
      assert.match(archive.env, /^TASKS_GOOGLE_SHEETS_RANGE=A:I$/m);
      for (const legacy of Object.keys(LEGACY_ENV_NAMES)) assert.doesNotMatch(archive.env, new RegExp(`^${legacy}=`, "m"));
      assert.doesNotMatch(result.stdout + result.stderr, /unused-private-secret|offline-app-secret/);
      assert.equal((result.stderr.match(/Legacy environment names:/g) || []).length, mode === "new" ? 0 : 1);
      assert.equal(readFileSync(path, "utf8"), content);
    } finally { cleanup(context.root); }
  }
});

test("packaging supports independent tokens and feedback range, and rejects partial bot groups", { skip: !windows }, () => {
  for (const mode of ["tokens", "partial-tasks", "partial-feedback", "empty-new"]) {
    const context = fixture();
    try {
      const path = join(context.root, ".env");
      let content = readFileSync(path, "utf8");
      if (mode === "tokens" || mode === "partial-tasks") content = content.replace(/^TASKS_SEATALK_APP_SECRET=.*\n/m, "");
      if (mode === "partial-tasks") content = content.replace(/^TASKS_SEATALK_ACCESS_TOKEN=.*\n/m, "");
      if (mode === "empty-new") content = content.replace(/^TASKS_SEATALK_SIGNING_SECRET=.*\n/m, "TASKS_SEATALK_SIGNING_SECRET=\nSEATALK_SIGNING_SECRET=unused-signing\n");
      if (mode === "tokens") content += "FEEDBACK_SEATALK_ACCESS_TOKEN=feedback-token\nFEEDBACK_SEATALK_SIGNING_SECRET=feedback-signing\nFEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID=feedback-sheet\nFEEDBACK_GOOGLE_SHEETS_RANGE=Feedback!A:I\n";
      if (mode === "partial-feedback") content += "FEEDBACK_GOOGLE_SHEETS_RANGE=A:I\n";
      writeFileSync(path, content);
      const result = build(context);
      if (mode === "tokens") {
        assert.equal(result.status, 0, result.stderr);
        const archive = inspect(context.zip);
        assert.match(archive.env, /^TASKS_SEATALK_ACCESS_TOKEN=offline-stale-token$/m);
        assert.match(archive.env, /^FEEDBACK_SEATALK_ACCESS_TOKEN=feedback-token$/m);
        assert.match(archive.env, /^FEEDBACK_GOOGLE_SHEETS_RANGE=Feedback!A:I$/m);
        assert.doesNotMatch(archive.env, /^(TASKS|FEEDBACK)_SEATALK_APP_(ID|SECRET)=/m);
      } else {
        assert.notEqual(result.status, 0);
        assert.equal(existsSync(context.zip), false);
      }
      assert.doesNotMatch(result.stdout + result.stderr, /offline-stale-token|feedback-token|feedback-signing|unused-signing/);
    } finally { cleanup(context.root); }
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { basename, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { LEGACY_ENV_NAMES } from "../src/env-names.js";
import { prepareDevice } from "../.agents/skills/deploy-duck/scripts/prepare-device.js";

function cleanup(root) {
  const target = resolve(root);
  assert.ok(target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith("duck-device-test-"));
  rmSync(target, { recursive: true, force: true });
}

test("device setup reports incomplete optional feedback configuration together", () => {
  const root = mkdtempSync(join(tmpdir(), "duck-device-test-"));
  try {
    const result = prepareDevice({ configRoot: root, environment: { FEEDBACK_SEATALK_APP_ID: "offline" } });
    assert.ok(result.missing.includes("FEEDBACK_SEATALK_APP_SECRET"));
    assert.ok(result.missing.includes("FEEDBACK_SEATALK_SIGNING_SECRET"));
    assert.ok(result.missing.includes("FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID"));
  } finally { cleanup(root); }
});

test("new-device setup creates minimal local files, reports missing credentials together and never invents owners", () => {
  const root = mkdtempSync(join(tmpdir(), "duck-device-test-"));
  try {
    const result = prepareDevice({ configRoot: root, environment: {} });
    assert.deepEqual(result.created, [".env", ".auth/allowlist.json", ".auth/session-secret"]);
    assert.deepEqual(JSON.parse(readFileSync(join(root, ".auth/allowlist.json"))), { owners: [], viewers: [] });
    assert.match(readFileSync(join(root, ".auth/session-secret"), "utf8"), /^[a-f0-9]{64}\n$/);
    assert.ok(result.missing.includes("GOOGLE_OAUTH_CLIENT_ID"));
    assert.ok(result.missing.includes("TASKS_SEATALK_SIGNING_SECRET"));
    assert.ok(result.missing.some((item) => item.includes("private key")));
    assert.equal(result.localInputsComplete, false);
    assert.equal(result.liveAccessVerified, false);
    assert.equal(existsSync(join(root, ".oauth")), false);
  } finally { cleanup(root); }
});

test("restoring an explicitly supplied key is idempotent and preserves all existing local configuration and roles", () => {
  const root = mkdtempSync(join(tmpdir(), "duck-device-test-"));
  try {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
    const source = join(root, "approved-key.json");
    writeFileSync(source, JSON.stringify({ type: "service_account", client_email: "test@example.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }), token_uri: "https://oauth2.googleapis.com/token" }));
    const values = { TASKS_SEATALK_APP_ID: "offline-app", TASKS_SEATALK_APP_SECRET: "offline-app-secret", TASKS_SEATALK_SIGNING_SECRET: "offline-signing", GOOGLE_OAUTH_CLIENT_ID: "offline-oauth", GOOGLE_OAUTH_CLIENT_SECRET: "offline-oauth-secret", TASKS_GOOGLE_SHEETS_SPREADSHEET_ID: "offline-sheet" };
    const result = prepareDevice({ configRoot: root, owners: [" OWNER@example.com "], serviceAccountFile: source, environment: values });
    assert.equal(result.localInputsComplete, true);
    assert.equal(result.liveAccessVerified, false);
    const paths = [".env", ".auth/allowlist.json", ".auth/session-secret", ".auth/google-service-account.json"];
    const before = paths.map((path) => readFileSync(join(root, path), "utf8"));
    const repeated = prepareDevice({ configRoot: root, owners: ["not-approved-for-existing-file@example.com"], environment: values });
    assert.deepEqual(repeated.created, []);
    assert.deepEqual(paths.map((path) => readFileSync(join(root, path), "utf8")), before);
    assert.deepEqual(JSON.parse(before[1]).owners, ["owner@example.com"]);
    assert.doesNotMatch(JSON.stringify(result), /offline-app-secret|offline-oauth-secret|BEGIN PRIVATE KEY/);
  } finally { cleanup(root); }
});

test("invalid credential input is rejected before creating local files", () => {
  const root = mkdtempSync(join(tmpdir(), "duck-device-test-"));
  try {
    const source = join(root, "invalid-key.json");
    writeFileSync(source, '{"private_key":"must-not-appear-in-errors"}');
    assert.throws(() => prepareDevice({ configRoot: root, serviceAccountFile: source, environment: {} }), /Selected service-account file is invalid/);
    assert.equal(existsSync(join(root, ".env")), false);
    assert.equal(existsSync(join(root, ".auth")), false);
  } finally { cleanup(root); }
});

test("device setup honors restored custom paths and an explicit session secret", () => {
  const root = mkdtempSync(join(tmpdir(), "duck-device-test-"));
  try {
    writeFileSync(join(root, ".env"), "AUTH_ALLOWLIST_PATH=access/approved.json\nGOOGLE_SERVICE_ACCOUNT_KEY_PATH=keys/sheets.json\nAUTH_SESSION_SECRET=offline-restored-secret\n");
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
    const source = join(root, "approved-key.json");
    writeFileSync(source, JSON.stringify({ type: "service_account", client_email: "test@example.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }));
    const result = prepareDevice({ configRoot: root, owners: ["approved@example.com"], serviceAccountFile: source, environment: {} });
    assert.ok(existsSync(join(root, "access/approved.json")));
    assert.ok(existsSync(join(root, "keys/sheets.json")));
    assert.equal(existsSync(join(root, ".auth/session-secret")), false);
    assert.ok(result.preserved.includes("AUTH_SESSION_SECRET"));
    assert.ok(!result.missing.some((item) => item.includes("private key") || item.includes("approved valid emails")));
  } finally { cleanup(root); }
});


test("device setup resolves legacy names without rewriting restored configuration", () => {
  const root = mkdtempSync(join(tmpdir(), "duck-device-test-"));
  try {
    const content = Object.keys(LEGACY_ENV_NAMES).map((name) => `${name}=offline`).join("\n") + "\n";
    writeFileSync(join(root, ".env"), content);
    const result = prepareDevice({ configRoot: root, environment: {} });
    assert.equal(result.missing.some((name) => name.startsWith("TASKS_")), false);
    assert.equal(result.missing.some((name) => name.startsWith("FEEDBACK_")), false);
    assert.equal(readFileSync(join(root, ".env"), "utf8"), content);
  } finally { cleanup(root); }
});

test("device setup accepts legacy environment inputs before creating the new template", () => {
  const root = mkdtempSync(join(tmpdir(), "duck-device-test-"));
  try {
    const result = prepareDevice({ configRoot: root, environment: Object.fromEntries(Object.keys(LEGACY_ENV_NAMES).map((name) => [name, "offline"])) });
    assert.equal(result.missing.some((name) => name.startsWith("TASKS_")), false);
  } finally { cleanup(root); }
});

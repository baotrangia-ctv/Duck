import { resolveEnvNames } from "../../../../src/env-names.js";
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createPrivateKey, randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

function validKey(path) {
  try {
    const key = JSON.parse(readFileSync(path, "utf8"));
    if (key.type !== "service_account" || typeof key.client_email !== "string" || !key.client_email.trim()
      || (key.token_uri && key.token_uri !== "https://oauth2.googleapis.com/token")) return false;
    createPrivateKey(key.private_key);
    return true;
  } catch { return false; }
}

function prepareDevice({ configRoot = repoRoot, owners = [], serviceAccountFile = "", environment = process.env } = {}) {
  const normalizedOwners = [...new Set(owners.map((email) => String(email).trim().toLowerCase()))];
  if (normalizedOwners.some((email) => !/^[^\s@]+@[^\s@]+$/.test(email))) throw new Error("Owner emails must be explicitly supplied valid addresses.");
  const root = resolve(configRoot);
  const values = {};
  const loadValues = () => {
    if (!existsSync(join(root, ".env"))) return;
    for (const line of readFileSync(join(root, ".env"), "utf8").split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (match && !values[match[1]]) values[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
    }
  };
  loadValues();
  let resolvedValues;
  let namesResolved = false;
  const refreshValues = () => {
    const inputs = { ...values };
    for (const [name, value] of Object.entries(environment)) if (value != null) inputs[name] = value;
    resolvedValues = resolveEnvNames(inputs, namesResolved ? { warn() {} } : {});
    namesResolved = true;
  };
  refreshValues();
  const value = (name) => resolvedValues[name] || "";
  const keyPath = resolve(root, value("GOOGLE_SERVICE_ACCOUNT_KEY_PATH") || ".auth/google-service-account.json");
  const allowlistPath = resolve(root, value("AUTH_ALLOWLIST_PATH") || ".auth/allowlist.json");
  if (serviceAccountFile && !existsSync(keyPath) && !validKey(resolve(serviceAccountFile))) throw new Error("Selected service-account file is invalid; no files were changed.");
  mkdirSync(join(root, ".auth"), { recursive: true });
  const result = { created: [], preserved: [], missing: [] };
  const create = (relative, content, path = join(root, relative)) => {
    if (existsSync(path)) result.preserved.push(relative);
    else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
      result.created.push(relative);
    }
  };
  create(".env", readFileSync(join(repoRoot, ".env.example"), "utf8"));
  const restoredValues = resolvedValues;
  loadValues();
  refreshValues();
  resolvedValues = { ...resolvedValues, ...restoredValues };
  create(".auth/allowlist.json", JSON.stringify({ owners: normalizedOwners, viewers: [] }, null, 2) + "\n", allowlistPath);
  if (value("AUTH_SESSION_SECRET")) result.preserved.push("AUTH_SESSION_SECRET");
  else if (existsSync(join(root, ".auth/session-secret"))) result.preserved.push(".auth/session-secret");
  else create(".auth/session-secret", randomBytes(32).toString("hex") + "\n");
  if (existsSync(keyPath)) result.preserved.push(".auth/google-service-account.json");
  else if (serviceAccountFile) {
    mkdirSync(dirname(keyPath), { recursive: true });
    copyFileSync(resolve(serviceAccountFile), keyPath, constants.COPYFILE_EXCL);
    result.created.push(".auth/google-service-account.json");
  }

  for (const name of ["TASKS_SEATALK_SIGNING_SECRET", "GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "TASKS_GOOGLE_SHEETS_SPREADSHEET_ID"]) {
    if (!value(name).trim()) result.missing.push(name);
  }
  if (!(value("TASKS_SEATALK_APP_ID") && value("TASKS_SEATALK_APP_SECRET")) && !value("TASKS_SEATALK_ACCESS_TOKEN")) result.missing.push("TASKS_SEATALK_APP_ID + TASKS_SEATALK_APP_SECRET (or TASKS_SEATALK_ACCESS_TOKEN)");
  const feedbackKeys = ["FEEDBACK_SEATALK_APP_ID", "FEEDBACK_SEATALK_APP_SECRET", "FEEDBACK_SEATALK_SIGNING_SECRET", "FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID", "FEEDBACK_GOOGLE_SHEETS_SHEET_NAME", "FEEDBACK_GOOGLE_SHEETS_WRITE_ENABLED", "FEEDBACK_EXTRACTOR", "FEEDBACK_SEATALK_ACCESS_TOKEN", "FEEDBACK_GOOGLE_SHEETS_RANGE"];
  if (feedbackKeys.some((name) => value(name).trim())) {
    for (const name of ["FEEDBACK_SEATALK_SIGNING_SECRET", "FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID"]) if (!value(name).trim()) result.missing.push(name);
    if (!(value("FEEDBACK_SEATALK_APP_ID") && value("FEEDBACK_SEATALK_APP_SECRET")) && !value("FEEDBACK_SEATALK_ACCESS_TOKEN")) {
      for (const name of ["FEEDBACK_SEATALK_APP_ID", "FEEDBACK_SEATALK_APP_SECRET"]) if (!value(name).trim()) result.missing.push(name);
    }
    const feedbackProvider = value("FEEDBACK_EXTRACTOR");
    for (const name of feedbackProvider === "chatflow" ? ["CHATFLOW_API_URL", "CHATFLOW_API_TOKEN"] : feedbackProvider === "compass" ? ["COMPASS_API_KEY"] : []) {
      if (!value(name).trim()) result.missing.push(name);
    }
  }
  const provider = value("TASK_EXTRACTOR").toLowerCase() || "auto";
  const providerKeys = provider === "chatflow" ? ["CHATFLOW_API_URL", "CHATFLOW_API_TOKEN"] : provider === "compass" ? ["COMPASS_API_KEY"] : [];
  for (const name of providerKeys) if (!value(name).trim()) result.missing.push(name);
  let allowlist;
  try { allowlist = JSON.parse(readFileSync(allowlistPath, "utf8")); } catch { /* Report only file names, never private JSON contents. */ }
  if (!Array.isArray(allowlist?.owners) || !Array.isArray(allowlist?.viewers)
    || ![...allowlist.owners, ...allowlist.viewers].length
    || [...allowlist.owners, ...allowlist.viewers].some((email) => typeof email !== "string" || !/^[^\s@]+@[^\s@]+$/.test(email.trim()))) result.missing.push(".auth/allowlist.json: approved valid emails");
  if (!validKey(keyPath)) result.missing.push(".auth/google-service-account.json: valid existing private key");
  result.localInputsComplete = result.missing.length === 0;
  result.liveAccessVerified = false;
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = { owners: [] };
    const mapping = { "--config-root": "configRoot", "--service-account": "serviceAccountFile" };
    for (let index = 2; index < process.argv.length; index += 2) {
      const flag = process.argv[index];
      const value = process.argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error("Each option requires a value.");
      if (flag === "--owner") options.owners.push(value);
      else if (mapping[flag]) options[mapping[flag]] = value;
      else throw new Error("Unknown setup option.");
    }
    console.log(JSON.stringify(prepareDevice(options)));
  } catch (error) {
    console.error(error.code ? "Device setup could not access a required local file." : error.message);
    process.exitCode = 1;
  }
}

export { prepareDevice };

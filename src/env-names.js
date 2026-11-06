import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LEGACY_ENV_NAMES = Object.freeze({
  "SEATALK_APP_ID": "TASKS_SEATALK_APP_ID",
  "SEATALK_APP_SECRET": "TASKS_SEATALK_APP_SECRET",
  "SEATALK_SIGNING_SECRET": "TASKS_SEATALK_SIGNING_SECRET",
  "SEATALK_ACCESS_TOKEN": "TASKS_SEATALK_ACCESS_TOKEN",
  "GOOGLE_SHEETS_SPREADSHEET_ID": "TASKS_GOOGLE_SHEETS_SPREADSHEET_ID",
  "GOOGLE_SHEETS_SHEET_NAME": "TASKS_GOOGLE_SHEETS_SHEET_NAME",
  "GOOGLE_SHEETS_RANGE": "TASKS_GOOGLE_SHEETS_RANGE",
  "GOOGLE_SHEETS_WRITE_ENABLED": "TASKS_GOOGLE_SHEETS_WRITE_ENABLED"
});

function resolveEnvNames(environment, { warn = (message) => console.warn(message) } = {}) {
  const values = { ...environment };
  const used = [];
  for (const [legacy, name] of Object.entries(LEGACY_ENV_NAMES)) {
    if (values[name] == null && values[legacy] != null && values[legacy] !== "") {
      values[name] = values[legacy];
      used.push(`${legacy} -> ${name}`);
    }
    delete values[legacy];
  }
  if (used.length) warn(`Legacy environment names: ${used.join(", ")}. Rename these settings.`);
  return values;
}

// The offline PowerShell packager exchanges configuration over stdin, never command arguments.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "--legacy-names") console.log(JSON.stringify(Object.keys(LEGACY_ENV_NAMES)));
  else {
    const warnings = [];
    const values = resolveEnvNames(JSON.parse(readFileSync(0, "utf8")), { warn: (message) => warnings.push(message) });
    console.log(JSON.stringify({ values, warnings }));
  }
}

export { LEGACY_ENV_NAMES, resolveEnvNames };

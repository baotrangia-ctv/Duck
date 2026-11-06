import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { LEGACY_ENV_NAMES, resolveEnvNames } from "../src/env-names.js";

test("new bot names win, including explicit empty values, without warnings", () => {
  const warnings = [];
  for (const [legacy, name] of Object.entries(LEGACY_ENV_NAMES)) {
    const result = resolveEnvNames({ [legacy]: "old-secret", [name]: "new-secret" }, { warn: (m) => warnings.push(m) });
    assert.equal(result[name], "new-secret");
    assert.equal(legacy in result, false);
    assert.equal(resolveEnvNames({ [legacy]: "old", [name]: "" })[name], "");
  }
  assert.deepEqual(warnings, []);
});

test("legacy fallback emits one names-only warning and never configures feedback", () => {
  const warnings = [];
  const input = Object.fromEntries(Object.keys(LEGACY_ENV_NAMES).map((name) => [name, "private-value"]));
  const result = resolveEnvNames(input, { warn: (m) => warnings.push(m) });
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0], /private-value/);
  for (const [legacy, name] of Object.entries(LEGACY_ENV_NAMES)) {
    assert.match(warnings[0], new RegExp(`${legacy} -> ${name}`));
    assert.equal(result[name], "private-value");
  }
  assert.equal(Object.keys(result).some((name) => name.startsWith("FEEDBACK_")), false);
  assert.equal(resolveEnvNames({ FEEDBACK_SEATALK_ACCESS_TOKEN: "feedback-only" }).TASKS_SEATALK_ACCESS_TOKEN, undefined);
});

test("runtime and tooling read legacy names only through the resolver", () => {
  const paths = ["server.js", ...readdirSync("src").filter((name) => name.endsWith(".js") && name !== "env-names.js").map((name) => join("src", name)), ".agents/skills/deploy-duck/scripts/prepare-device.js", ".agents/skills/deploy-duck/scripts/build-demo-zip.ps1"];
  for (const path of paths) {
    const text = readFileSync(path, "utf8");
    for (const name of Object.keys(LEGACY_ENV_NAMES)) {
      assert.doesNotMatch(text, new RegExp(`(?<![A-Z_])${name}(?![A-Z_])`), path);
    }
  }
});

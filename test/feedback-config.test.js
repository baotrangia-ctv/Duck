import test from "node:test";
import assert from "node:assert/strict";
import { feedbackConfiguration } from "../src/feedback-config.js";

test("feedback stays disabled when incomplete and requires a secret off loopback", () => {
  assert.equal(feedbackConfiguration().enabled, false);
  assert.equal(feedbackConfiguration({ appId: "fake" }).enabled, false);
  const config = { appId: "fake", appSecret: "fake", spreadsheetId: "fake" };
  assert.throws(() => feedbackConfiguration(config), /SIGNING_SECRET/);
  const local = feedbackConfiguration(config, { loopback: true });
  assert.equal(local.enabled, true);
  assert.equal(local.writeEnabled, false);
  assert.equal(local.provider, "rules");
  assert.equal(local.sheetName, "Sheet1");
});


test("partial feedback startup warns once with grouped missing names only", () => {
  const warnings = [];
  feedbackConfiguration({ appId: "private-value" }, { loopback: true, warn: (message) => warnings.push(message) });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /SeaTalk.*FEEDBACK_SEATALK_APP_SECRET/);
  assert.match(warnings[0], /Sheets.*FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID/);
  assert.doesNotMatch(warnings[0], /private-value/);
  feedbackConfiguration({}, { warn: (message) => warnings.push(message) });
  assert.equal(warnings.length, 1);
});


test("feedback accepts only its own pre-issued token and preserves its range", () => {
  const config = feedbackConfiguration({ accessToken: "feedback-only", signingSecret: "signing", spreadsheetId: "sheet", range: "Feedback!A:I" });
  assert.equal(config.enabled, true);
  assert.equal(config.accessToken, "feedback-only");
  assert.equal(config.range, "Feedback!A:I");
  assert.equal(feedbackConfiguration({ accessToken: "feedback-only", spreadsheetId: "sheet" }, { loopback: true }).range, "A:J");
});

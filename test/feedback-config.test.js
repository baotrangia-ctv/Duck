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

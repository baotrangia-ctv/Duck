import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { feedbackConfiguration } from "../src/feedback-config.js";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../server.js", import.meta.url), "utf8");

test("both SeaTalk clients receive the shared platform URL", () => {
  const options = [];
  class Client { constructor(config) { options.push(config); } }
  const globals = {
    process: { env: { SEATALK_API_BASE_URL: "https://seatalk.invalid" } },
    SeaTalkClient: Client, FeedbackSheetsClient: class {},
    feedbackConfig: {}, googleTokenProvider: {}, createFeedbackExtractor: () => ({}),
    chatflowUrl: "", chatflowToken: "",
  };
  runInNewContext(source.slice(source.indexOf("const seatalk ="), source.indexOf("const chatflowUrl =")), globals);
  runInNewContext(source.slice(source.indexOf("const feedbackBot ="), source.indexOf("const feedbackDrafts =")), globals);
  assert.deepEqual(options.map((config) => config.baseUrl), ["https://seatalk.invalid", "https://seatalk.invalid"]);
});


test("feedback startup reports a missing public signing secret and exits without a stack", () => {
  const errors = [];
  const stopped = new Error("exit");
  const start = source.search(/(?:const|let) feedbackConfig[ =;]/);
  const code = source.slice(start, source.indexOf("const tasksBot ="));
  assert.throws(() => runInNewContext(code, {
    feedbackConfiguration, host: "0.0.0.0", isLoopbackHost: () => false,
    process: { env: { FEEDBACK_SEATALK_APP_ID: "fake", FEEDBACK_SEATALK_APP_SECRET: "fake", FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID: "fake" }, exit: (status) => { assert.equal(status, 1); throw stopped; } },
    console: { error: (message) => errors.push(message), warn() {}, info() {} },
  }), (error) => error === stopped);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /FEEDBACK_SEATALK_SIGNING_SECRET/);
  assert.doesNotMatch(errors[0], /\n| at /);
});

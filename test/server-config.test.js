import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveEnvNames } from "../src/env-names.js";
import { feedbackConfiguration } from "../src/feedback-config.js";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../server.js", import.meta.url), "utf8");

test("both SeaTalk clients receive the shared platform URL", () => {
  const options = [];
  class Client { constructor(config) { options.push(config); } }
  const globals = {
    process: { env: { SEATALK_API_BASE_URL: "https://seatalk.invalid" } },
    runtimeEnv: {}, SeaTalkClient: Client, FeedbackSheetsClient: class {},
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


test("server wires bot-specific credentials, signing gates and Sheet ranges through resolved names", () => {
  const warnings = [];
  class Client { constructor(options) { Object.assign(this, options); } }
  const code = source.slice(source.indexOf("const runtimeEnv ="), source.indexOf("const authAllowlist ="));
  const result = runInNewContext(code + "\n({ tasksBot, feedbackBot, feedbackConfig })", {
    process: { env: {
      HOST: "127.0.0.1", TASKS_SEATALK_APP_ID: "tasks-app", TASKS_SEATALK_APP_SECRET: "tasks-secret",
      TASKS_SEATALK_SIGNING_SECRET: "tasks-signing", TASKS_SEATALK_ACCESS_TOKEN: "tasks-token",
      TASKS_GOOGLE_SHEETS_SPREADSHEET_ID: "tasks-sheet", TASKS_GOOGLE_SHEETS_RANGE: "Tasks!A:I", TASKS_GOOGLE_SHEETS_WRITE_ENABLED: "true",
      FEEDBACK_SEATALK_ACCESS_TOKEN: "feedback-token", FEEDBACK_SEATALK_SIGNING_SECRET: "feedback-signing",
      FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID: "feedback-sheet", FEEDBACK_GOOGLE_SHEETS_RANGE: "Feedback!A:I",
      SEATALK_API_BASE_URL: "https://seatalk.invalid", SEATALK_APP_SECRET: "ignored-legacy-secret",
    }, exit: () => assert.fail("unexpected exit") },
    resolveEnvNames: (env) => resolveEnvNames(env, { warn: (message) => warnings.push(message) }),
    feedbackConfiguration, isLoopbackHost: () => true, root: ".", resolve: (...parts) => parts.join("/"),
    SeaTalkClient: Client, GoogleSheetsClient: Client, FeedbackSheetsClient: Client,
    GoogleServiceAccountTokenProvider: class {}, createTaskExtractor: () => ({}), createFeedbackExtractor: () => ({}),
    createFeedbackFlow: () => ({}), createNoPicFlow: () => ({}), updateProcessing() {}, console: { info() {}, warn() {}, error() {} },
  });
  assert.equal(result.tasksBot.seatalk.appSecret, "tasks-secret");
  assert.equal(result.tasksBot.seatalk.accessToken, "tasks-token");
  assert.equal(result.tasksBot.sheets.range, "Tasks!A:I");
  assert.equal(result.tasksBot.writeEnabled, true);
  assert.equal(result.feedbackBot.seatalk.appSecret, "");
  assert.equal(result.feedbackBot.seatalk.accessToken, "feedback-token");
  assert.equal(result.feedbackBot.sheets.range, "Feedback!A:I");
  assert.equal(result.feedbackBot.signingSecret, "feedback-signing");
  assert.equal(result.feedbackBot.enabled, true);
  assert.equal(result.feedbackBot.writeEnabled, false);
  assert.equal(result.feedbackBot.seatalk.baseUrl, result.tasksBot.seatalk.baseUrl);
  assert.deepEqual(warnings, []);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

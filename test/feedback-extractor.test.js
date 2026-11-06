import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createFeedbackExtractor, extractFeedback } from "../src/feedback-extractor.js";

test("feedback rules cover every category and all types", async () => {
  const cases = JSON.parse(readFileSync(new URL("./fixtures/feedback-cases.json", import.meta.url)));
  const extractor = createFeedbackExtractor();
  for (const item of cases) {
    const result = await extractor.extract(item.message);
    assert.equal(result.category, item.category, item.message);
    assert.equal(result.type, item.type, item.message);
    assert.equal(result.description, item.message);
  }
});

test("feedback strips verified multiword mentions and keeps only observed URLs", () => {
  const payload = { event: { message: { text: { mentioned_list: [{ username: "Feedback Bot", location: 0, length: 13 }] } } } };
  assert.equal(extractFeedback("@Feedback Bot  ", payload).description, "");
  const result = extractFeedback("@Feedback Bot Lỗi UI https://example.invalid/a.png https://example.invalid/a.png", payload);
  assert.equal(result.description.startsWith("Lỗi UI"), true);
  assert.deepEqual(result.references, ["https://example.invalid/a.png"]);
  assert.deepEqual(extractFeedback("ảnh đính kèm", { file_id: "opaque" }).references, []);
  assert.equal(extractFeedback("@Feedback Bot Lỗi", {}).description, "@Feedback Bot Lỗi");
  assert.equal(extractFeedback("").description, "");
});

test("optional providers use shared settings, closed enums and safe rules fallback", async () => {
  for (const provider of ["chatflow", "compass"]) {
    let request;
    const extractor = createFeedbackExtractor({ provider, chatflowUrl: "https://example.invalid", chatflowToken: "fake", compassApiKey: "fake", fetchImpl: async (url, options) => {
      request = JSON.parse(options.body);
      return { ok: true, text: async () => JSON.stringify({ answer: '{"category":"UI/UX","type":"BUG","description":"invented","references":["https://invented.invalid"]}' }), json: async () => ({ choices: [{ message: { content: '{"category":"UI/UX","type":"BUG"}' } }] }) };
    } });
    const result = await extractor.extract("cải thiện layout");
    assert.equal(result.type, "BUG");
    assert.equal(result.description, "cải thiện layout");
    assert.deepEqual(result.references, []);
    assert.match(JSON.stringify(request), /Feedback extraction policy/);
  }
  for (const response of [{ ok: false }, { ok: true, text: async () => "broken" }, { ok: true, text: async () => '{"category":"INVALID","type":"INVALID"}' }]) {
    const extractor = createFeedbackExtractor({ provider: "chatflow", chatflowUrl: "https://example.invalid", chatflowToken: "fake", fetchImpl: async () => response });
    assert.deepEqual(await extractor.extract("lỗi Lua"), extractFeedback("lỗi Lua"));
  }
  assert.equal(createFeedbackExtractor({ provider: "compass" }).provider, "rules");
});


test("Vietnamese rules preserve accents, NFC and Unicode token boundaries", () => {
  assert.equal(extractFeedback("LỢI ÍCH").type, "IMPROVEMENT");
  assert.equal(extractFeedback("lỗi".normalize("NFD")).type, "BUG");
  assert.equal(extractFeedback("giặt").category, "OTHER");
  assert.equal(extractFeedback("đerroré").type, "IMPROVEMENT");
  assert.equal(extractFeedback("đuié").category, "OTHER");
  assert.equal(extractFeedback("bi loi, game bi giat").category, "PERFORMANCE");
  assert.equal(extractFeedback("bi loi, game bi giat").type, "BUG");
});

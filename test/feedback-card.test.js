import test from "node:test";
import assert from "node:assert/strict";
import { buildFeedbackCard } from "../src/feedback-card.js";
import { parseFeedbackButtonValue } from "../src/feedback-routing.js";

test("feedback card marks exactly the selected type and has a separate confirm button", () => {
  for (const type of ["BUG", "IMPROVEMENT", "FEATURE REQUEST"]) {
    const card = buildFeedbackCard({ draftId: "draft-1", type, category: "OTHER", description: "Góp ý" });
    const elements = card.interactive_message.elements;
    const selected = elements[2].button_group.filter((button) => button.text.startsWith("✓"));
    assert.equal(selected.length, 1);
    assert.equal(selected[0].text, `✓ ${type}`);
    assert.equal(parseFeedbackButtonValue(selected[0].value).type, type);
    assert.equal(elements[3].button.value, "fb:confirm:draft-1");
    assert.match(elements[1].description.text, /N\/A/);
    const completed = buildFeedbackCard({ no: 7, type }, { completed: true }).interactive_message.elements;
    assert.equal(completed.length, 2);
    assert.equal(completed[0].title.text, "Đã ghi góp ý #7");
  }
});

test("feedback grammar is separate and rejects malformed callbacks", () => {
  assert.deepEqual(parseFeedbackButtonValue("fb:confirmed:draft"), { kind: "confirmed", draftId: "draft" });
  for (const value of ["task:confirm:draft", "fb:type:draft", "fb:type:draft:OTHER", "fb:confirm:draft:BUG", "fb:confirm:", "fb:type:draft:BUG:extra"]) assert.equal(parseFeedbackButtonValue(value), null);
});

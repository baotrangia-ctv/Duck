import test from "node:test";
import assert from "node:assert/strict";
import { findDuplicateFeedback } from "../src/feedback-duplicates.js";

const row = (no, description, type = "BUG") => [no, "user@example.com", "OTHER", "", description, "", type, "P2", "DONE"];
const find = (description, rows, options) => findDuplicateFeedback({ description, type: "BUG" }, rows, options);

test("exact duplicates normalize Vietnamese, punctuation and Sheet literal prefixes across types", () => {
  for (const description of ["Đăng nhập lỗi!", "DANG NHAP LOI", "'=Đăng nhập lỗi"]) {
    assert.equal(find("=đăng nhập lỗi", [row(12, description, "IMPROVEMENT")])[0].reason, "exact");
  }
});

test("containment requires four meaningful tokens and ignores Type", () => {
  assert.equal(find("editor crashes loading large maps", [row(2, "editor crashes loading large maps today", "IMPROVEMENT")])[0].reason, "containment");
  assert.deepEqual(find("editor crashes", [row(2, "editor crashes loading large maps")]), []);
});

test("Jaccard uses inclusive configurable 0.6 threshold and same Type by default", () => {
  const rows = [row(2, "alpha beta gamma epsilon")];
  assert.equal(find("alpha beta gamma delta", rows)[0].score, 0.6);
  assert.deepEqual(find("alpha beta gamma delta", rows, { threshold: 0.61 }), []);
  assert.deepEqual(find("alpha beta gamma delta zeta", rows), []);
  const otherType = [row(2, "alpha beta gamma epsilon", "IMPROVEMENT")];
  assert.deepEqual(find("alpha beta gamma delta", otherType), []);
  assert.equal(find("alpha beta gamma delta", otherType, { requireSameType: false }).length, 1);
});

test("empty, unrelated and invalid rows do not match; matches cap at three by score then newest No", () => {
  assert.deepEqual(find("", [row(1, "")]), []);
  assert.deepEqual(find("editor crashes", [row(1, "physics gravity")]), []);
  const rows = [row("No", "editor crashes"), row("", "editor crashes"), row("bad", "editor crashes"), row(99, ""), ...[1, 8, 3, 5].map((no) => row(no, "editor crashes"))];
  assert.deepEqual(find("editor crashes", rows).map((match) => match.no), [8, 5, 3]);
  assert.deepEqual(find("alpha beta gamma delta", [row(90, "alpha beta gamma epsilon"), row(1, "alpha beta gamma delta")]).map((match) => match.no), [1, 90]);
});

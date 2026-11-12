import test from "node:test";
import assert from "node:assert/strict";
import { buildTaskRow } from "../src/google-sheets.js";
import { sheetRowToTask } from "../src/sheet-task-updates.js";
import { createTaskExtractor } from "../src/task-extractor.js";
import { buildConfirmationMessage } from "../src/seatalk.js";

test("Sheet row deadlines recover legacy serials without guessing ambiguous date text", () => {
  for (const [input, expected] of [
    [46346, "11/20/2026"], ["46346", "11/20/2026"],
    ["11/20/2026", "11/20/2026"], ["2026-11-20", "2026-11-20"],
    ["garbage", "garbage"], ["99999", "99999"], ["10000", "10000"],
    ["46346.5", "46346.5"], ["02/30/2026", "02/30/2026"], [null, ""],
  ]) {
    assert.equal(sheetRowToTask([1, "Task", "pic@example.com", input], 2).deadline, expected);
  }
});

test("task row deadlines are numeric dates across month, year and leap-day boundaries", () => {
  for (const [input, serial] of [
    ["11/20/2026", 46346], ["2026-11-20", 46346], ["46346", 46346],
    ["1/2/2027", 46389], ["12/31/2026", 46387], ["01/01/2027", 46388],
    ["02/29/2028", 46812],
  ]) {
    assert.equal(buildTaskRow({ deadline: input })[0][3], serial, input);
  }
  for (const input of ["", "garbage", "02/29/2026", "2026-02-30", "5/6"]) {
    assert.equal(buildTaskRow({ deadline: input })[0][3], input ? `'${input}` : "");
  }
});

test("rules extraction and confirmation preview retain MM/DD/YYYY before the Sheet write", async () => {
  const extractor = createTaskExtractor({ provider: "rules", referenceDate: "2026-11-12" });
  const fields = await extractor.extract("Cập nhật dashboard trước 20/11/2026", {});
  assert.equal(fields.deadline, "11/20/2026");
  const preview = buildConfirmationMessage({ ...fields, task: fields.taskContent }, "draft-1");
  assert.match(preview.interactive_message.elements[1].description.text, /\*\*Deadline:\*\* 11\/20\/2026/);
});

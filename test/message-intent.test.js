import test from "node:test";
import assert from "node:assert/strict";
import { classifyNoPicIntent, selectTasks, formatTaskList, hasAssignmentPic, TASK_LIST_LIMIT } from "../src/message-intent.js";

test("no-PIC classifier recognizes links, lists and unknown chat", () => {
  const examples = {
    get_sheet_link: ["cho mình link task", "link sheet task đâu", "gửi link tasks hiện tại", "task sheet ở đâu", "cho minh link task", "gui link sheet voi!", "Bạn ơi, link tasks hiện tại?", "LINK SHEET TASK ĐÂU?"],
    list_tasks: ["list task đang IN PROGRESS", "task của userA", "những task quá hạn", "task DONE tuần này", "task P0 chưa xong", "liet ke task hom nay", "danh sach tasks cua toi", "xem task PIC a@example.com"],
    unknown: ["Bot làm được gì?", "chào bot", "hello", "cảm ơn", "???", "linkage taskforce", "hôm nay vui quá", "giúp mình với"],
  };
  for (const [intent, texts] of Object.entries(examples)) {
    for (const text of texts) assert.equal(classifyNoPicIntent(text).intent, intent, text);
  }
});


test("task filters combine identity, status, priority and Vietnam deadline scopes", () => {
  const options = { referenceDate: "2026-10-22", senderEmail: "me@example.com" };
  assert.deepEqual(classifyNoPicIntent("task P0 chưa xong của tôi hôm nay", options).filters, {
    open: true, priority: "P0", pic: "me@example.com", deadline: { scope: "today", from: "2026-10-22", to: "2026-10-22" },
  });
  assert.equal(classifyNoPicIntent("list task creator: me@example.com", options).filters.creator, "me@example.com");
  assert.equal(classifyNoPicIntent("list task do tôi tạo", options).filters.creator, "me@example.com");
  assert.deepEqual(classifyNoPicIntent("task DONE tuần này", options).filters.deadline, { scope: "this_week", from: "2026-10-19", to: "2026-10-25" });
  assert.deepEqual(classifyNoPicIntent("list task tháng 2/2028", options).filters.deadline, { scope: "month", from: "2028-02-01", to: "2028-02-29" });
  const tasks = [
    { id: 3, task: "secret-free task", pic: "me@example.com", creator: "creator@example.com", status: "TODO", priority: "P0", deadline: "10/22/2026" },
    { id: 1, pic: "me@example.com", status: "DONE", priority: "P0", deadline: "10/21/2026" },
    { id: 2, pic: "other@example.com", status: "TODO", priority: "P1", deadline: "10/20/2026" },
  ];
  assert.deepEqual(selectTasks(tasks, classifyNoPicIntent("task P0 chưa xong của tôi hôm nay", options).filters).map((task) => task.id), [3]);
  assert.deepEqual(selectTasks(tasks, classifyNoPicIntent("những task quá hạn", options).filters).map((task) => task.id), [2]);
  assert.deepEqual(selectTasks(tasks).map((task) => task.id), [2, 1, 3]);
  assert.equal(selectTasks(tasks, { creator: "creator" }).length, 1);
});

test("verified person mentions become list filters while assignment PIC stays in task flow", () => {
  const text = "@bot list task của @An";
  const payload = { event: { message: { text: { content: text, mentioned_list: [
    { username: "bot", location: 0, length: 4 }, { username: "An", location: 19, length: 3, email: "an@example.com" },
  ] } } } };
  assert.equal(classifyNoPicIntent(text, { payload }).filters.pic, "an@example.com");
  assert.equal(hasAssignmentPic(text, payload), true);
  assert.equal(hasAssignmentPic("chào bot", { event: { email: "sender@example.com" } }), false);
});

test("list formatting caps lines, adds link and omits private columns", () => {
  const tasks = Array.from({ length: TASK_LIST_LIMIT + 2 }, (_, index) => ({ id: index + 1, task: "Work", pic: "a@example.com", status: "TODO", deadline: "10/22/2026", priority: "P1", creator: "PRIVATE", createdAt: "PRIVATE" }));
  const text = formatTaskList(tasks, {}, "test-sheet");
  assert.match(text, /17 task/);
  assert.match(text, /và 2 task nữa/);
  assert.match(text, /docs.google.com\/spreadsheets\/d\/test-sheet\/edit/);
  assert.doesNotMatch(text, /PRIVATE|#16/);
  assert.match(formatTaskList([], {}, "test"), /Không có task nào khớp/);
});


test("overdue formatting and combined PIC/creator filters remain independent", () => {
  const filters = classifyNoPicIntent("list task PIC an@example.com creator bao@example.com quá hạn", { referenceDate: "2026-10-22" }).filters;
  assert.equal(filters.pic, "an@example.com");
  assert.equal(filters.creator, "bao@example.com");
  assert.match(formatTaskList([], filters, "test"), /quá hạn/);
});

test("natural Vietnamese unfinished-task requests directly produce open filters", () => {
  for (const text of ["@bot các task chưa xong", "@bot các task chưa xong", "cac task chua xong", "task chưa xong", "cho mình các task chưa hoàn thành", "lọc tasks chưa done", "loc task chua hoan thanh", "những công việc chưa xong"]) {
    const result = classifyNoPicIntent(text);
    assert.equal(result.intent, "list_tasks", text);
    assert.equal(result.filters.open, true, text);
    assert.equal(result.filters.status, undefined, text);
  }
  assert.equal(classifyNoPicIntent("task nào quá hạn").filters.deadline.scope, "overdue");
  assert.equal(classifyNoPicIntent("các task đã xong").filters.status, "DONE");
  assert.equal(classifyNoPicIntent("giao task mới cho @An chưa xong").intent, "unknown");
});

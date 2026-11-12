import test from "node:test";
import assert from "node:assert/strict";
import { classifyNoPicIntent, selectTasks, formatTaskList, hasAssignmentPic, isSelfReference, TASK_LIST_LIMIT } from "../src/message-intent.js";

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


test("giving and receiving first-person queries keep Creator and PIC directions", () => {
  const options = { senderEmail: "sender@example.com", referenceDate: "2026-10-22" };
  for (const text of ["task tôi giao", "các task tôi giao", "task mình giao", "task tôi đã giao", "task tôi tạo", "task do tôi tạo", "task tôi assign", "tôi giao cho ai", "task tôi giao cho người khác", "toi giao", "task minh giao", "!!! TASK TÔI GIAO ???", "task P0 tôi giao chưa xong", "task tôi giao quá hạn"]) {
    const result = classifyNoPicIntent(text, options);
    assert.equal(result.intent, "list_tasks", text);
    assert.equal(result.filters.creator, options.senderEmail, text);
    assert.equal(result.filters.pic, undefined, text);
  }
  for (const text of ["task của tôi", "task tôi đang làm", "task được giao cho tôi", "task tôi phải làm", "task duoc giao cho toi"]) {
    const result = classifyNoPicIntent(text, options);
    assert.equal(result.intent, "list_tasks", text);
    assert.equal(result.filters.pic, options.senderEmail, text);
    assert.equal(result.filters.creator, undefined, text);
  }
  assert.equal(classifyNoPicIntent("task tôi giao").filters.creator, "__missing_sender__");
  const filters = classifyNoPicIntent("task P0 tôi giao chưa xong", options).filters;
  assert.equal(filters.open, true);
  assert.equal(filters.priority, "P0");
  assert.equal(classifyNoPicIntent("task tôi giao quá hạn", options).filters.deadline.scope, "overdue");
  assert.deepEqual(selectTasks([{ creator: "SENDER@EXAMPLE.COM" }, { creator: "sender@other.com" }], { creator: "Sender@Example.com" }), [{ creator: "SENDER@EXAMPLE.COM" }]);
});

test("verified giving mentions filter Creator without interpreting bare third-person names", () => {
  for (const text of ["task @An giao", "task do @An giao"]) {
    const payload = { event: { message: { text: { content: text, mentioned_list: [{ username: "An", location: text.indexOf("@An"), length: 3, email: "an@example.com" }] } } } };
    const result = classifyNoPicIntent(text, { payload });
    assert.equal(result.intent, "list_tasks");
    assert.equal(result.filters.creator, "an@example.com");
    assert.equal(result.filters.pic, undefined);
  }
  assert.equal(classifyNoPicIntent("task An giao").intent, "unknown");
});


test("self-reference requires a doer phrase with concrete work, using Unicode boundaries", () => {
  for (const text of ["tôi cần polish bot", "tôi phải làm báo cáo", "tôi sẽ review PR", "tôi muốn sửa bug", "tôi đang deploy bot", "tôi dự định viết docs", "tôi định test build", "mình cần sửa lỗi", "mình sẽ test", "mình phải deploy", "em sẽ làm báo cáo", "em cần fix bug", "em phải review", "tôi làm báo cáo", "tôi lo backend", "tôi nhận sửa bot", "để tôi viết docs", "để mình deploy", "để em test", "tôi tự fix bug", "toi can polish bot", "minh se deploy", "Trong hôm nay tôi cần polish xong bot assign task", "tôi cần review PR"]) {
    assert.equal(isSelfReference(text), true, text);
    assert.equal(hasAssignmentPic(text), true, text);
  }
  for (const text of ["Bot làm được gì?", "chào bot", "tôi cần giúp đỡ", "tôi muốn xem task chưa xong", "cho tôi link task", "Các task tôi giao", "task của tôi", "task được giao cho tôi", "giao task", "tôi cần", "tôi sẽ", "tôi là ai", "antoican deploy", "để tôi", "tôi muốn hỗ trợ", "tôi đang ở đâu"]) {
    assert.equal(isSelfReference(text), false, text);
    assert.equal(hasAssignmentPic(text), false, text);
  }
});

test("self-reference routing preserves list/link precedence and explicit PIC", () => {
  for (const text of ["Các task tôi giao", "task của tôi", "tôi muốn xem task chưa xong", "liệt kê task tôi đang làm", "các task tôi phải làm"]) assert.equal(classifyNoPicIntent(text).intent, "list_tasks", text);
  assert.equal(classifyNoPicIntent("cho tôi link task").intent, "get_sheet_link");
  for (const text of ["tôi cần polish xong bot assign task", "mình sẽ sửa bot giao task", "em phải sửa log task", "tôi đang làm task báo cáo"]) assert.equal(classifyNoPicIntent(text).intent, "unknown", text);
  assert.equal(classifyNoPicIntent("giao task").intent, "unknown");
});


test("self-reference does not intercept existing update and reminder intents", () => {
  for (const text of ["tôi cần đổi deadline Task ID 5 sang ngày mai", "tôi sẽ cập nhật status Task ID 5 sang DONE", "Các task sau cần remind: 5"]) assert.equal(hasAssignmentPic(text), false, text);
});

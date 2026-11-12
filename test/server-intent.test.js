import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createNoPicFlow, MENU_TTL_MS, MAX_MENUS } from "../src/no-pic-flow.js";
import { isBotAddressed } from "../src/message-mentions.js";
import { parseReminderCommand } from "../src/task-reminder.js";
import { detectTaskIntent } from "../src/sheet-task-updates.js";
import { parseConfirmationButtonValue } from "../src/confirmation-routing.js";
import { GoogleSheetsClient } from "../src/google-sheets.js";

import { createTaskExtractor, getReferenceDate } from "../src/task-extractor.js";
import { createThreadSession, createTask, resolveTaskRoute } from "../src/thread-sessions.js";
import { buildConfirmationMessage } from "../src/seatalk.js";
import { randomBytes } from "node:crypto";

const source = readFileSync(new URL("../server.js", import.meta.url), "utf8");
function declaration(name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  const tail = source.slice(start);
  return tail.slice(0, tail.slice(1).search(/\n(?:async )?function /) + 1);
}

function record(text = "@bot Bot làm được gì?", people = false) {
  return {
    id: "message", appId: "app", parsed: { kind: "message", eventType: "new_mentioned_message_received_from_group_chat", text, email: "sender@example.com", employeeCode: "sender", groupId: "group", threadId: "thread" },
    payload: { event: { message: { text: { content: text, mentioned_list: [
      { username: "bot", location: 0, length: 4, app_id: "app" },
      ...(people ? [{ username: "An", location: text.indexOf("@An"), length: 3, email: "an@example.com" }] : []),
    ] } } } },
  };
}

function setup({ realDrafts = false } = {}) {
  const sent = [], patches = [], drafts = [];
  let clock = 0, reads = 0;
  const tasks = Array.from({ length: 17 }, (_, index) => ({ id: index + 1, task: "Báo cáo", pic: "an@example.com", creator: "sender@example.com", status: "IN PROGRESS", priority: "P0", deadline: "11/20/2026" }));
  const googleSheets = { spreadsheetId: "test-sheet", isConfigured: () => true, isAuthorized: () => true, listTasks: async () => { reads += 1; return tasks; } };
  const seatalk = { isConfigured: () => true, sendReply: async (target, message) => sent.push({ target, message }) };
  const updateProcessing = (record, patch) => patches.push(patch);
  const noPicFlow = createNoPicFlow({ seatalk, googleSheets, updateProcessing, now: () => clock });
  const globals = {
    Buffer, tasksBot: { id: "tasks" }, noPicFlow, googleSheets, seatalk, updateProcessing, parseReminderCommand, detectTaskIntent, parseConfirmationButtonValue,
    shouldProcessMessage: isBotAddressed, readRequestBody: async () => Buffer.from("{}"), getHeader: () => "", signaturesMatch: () => true,
    sendJson: () => {}, getThreadSession: () => ({}), resolveTaskRoute: () => ({ kind: "new" }), createNewTask: () => ({}),
    processTaskForTask: async () => drafts.push("draft"), findSessionTaskByMessageId: () => null,
    processSheetTaskUpdate: async () => drafts.push("update"), sheetMessageReferences: new Map(),
  };
  const functions = ["processTask", "handleWebhook"];
  if (realDrafts) {
    Object.assign(globals, {
      taskExtractor: createTaskExtractor({ provider: "rules" }),
      threadSessions: new Map(), confirmationDrafts: new Map(), createThreadSession,
      createTask, resolveTaskRoute, buildConfirmationMessage, randomBytes,
    });
    functions.push("conversationKey", "threadTarget", "normalizeEmail", "resolvePicEmployeeCode",
      "getThreadSession", "createNewTask", "draftFromFields", "updateTaskFromDraft",
      "processTaskForTask", "sendConfirmationCard");
  }
  const api = runInNewContext(functions.map(declaration).join("\n") + "\n({processTask, handleWebhook})", globals);
  async function webhook(item, duplicate = false) {
    globals.addMessage = () => ({ record: item, duplicate });
    await api.handleWebhook({}, {});
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { sent, patches, drafts, tasks, googleSheets, seatalk, noPicFlow, api, webhook, threadSessions: globals.threadSessions, reads: () => reads, advance: () => { clock += MENU_TTL_MS; } };
}

const textOf = (context) => context.sent.at(-1).message.text.content;
const buttonsOf = (context) => context.sent.at(-1).message.interactive_message.elements.filter((element) => element.element_type === "button").map((element) => element.button);
const click = (value, email = "sender@example.com") => ({ id: "click", parsed: { kind: "interaction", buttonValue: value, email } });

test("intent menu uses three vertical buttons with the requested labels", async () => {
  const context = setup();
  await context.webhook(record());
  const elements = context.sent[0].message.interactive_message.elements;
  assert.deepEqual(elements.slice(1).map((element) => element.element_type), ["button", "button", "button"]);
  assert.deepEqual(elements.slice(1).map((element) => element.button.text), ["Danh sách tasks hiện tại", "Lọc tasks theo yêu cầu", "Giao task mới"]);
  assert.deepEqual(elements.slice(1).map((element) => element.button.value.split(":").at(-1)), ["link", "list", "assign"]);
});

test("unfinished-task questions read and filter Sheets without first choosing a menu", async () => {
  for (const text of ["@bot các task chưa xong", "@bot các task chưa xong", "@bot task chưa hoàn thành"]) {
    const context = setup();
    context.tasks[0].status = "TODO";
    context.tasks.push({ ...context.tasks[0], id: 18, status: "DONE" }, { ...context.tasks[0], id: 19, status: "NOT DO" });
    await context.webhook(record(text));
    assert.equal(context.reads(), 1, text);
    assert.equal(context.drafts.length, 0);
    assert.match(textOf(context), /chưa xong/);
    assert.match(textOf(context), /17 task/);
    assert.doesNotMatch(textOf(context), /#18|#19/);
  }
});

test("real SeaTalk bot mentions with seatalk_id reach the no-PIC menu", async () => {
  const parse = runInNewContext(`${declaration("parseSeaTalkEvent")}; parseSeaTalkEvent`);
  const text = "@Duck Tasks bạn làm được gì";
  for (const eventType of ["new_mentioned_message_received_from_group_chat", "new_mentioned_message_received_from_thread"]) {
    const context = setup();
    const payload = {
      event_type: eventType, app_id: "app", event: {
        group_id: "group", message: {
          message_id: "source", thread_id: "", quoted_message_id: "",
          sender: { seatalk_id: "sender-id", employee_code: "sender", email: "sender@example.com", sender_type: 1 },
          text: { plain_text: text, mentioned_list: [{ username: "Duck Tasks", seatalk_id: "bot-id", employee_code: "", email: "", location: 0, length: 11 }] },
        },
      },
    };
    const item = { id: "real-shape", appId: payload.app_id, parsed: parse(payload), payload };
    await context.webhook(item);
    assert.equal(context.sent.length, 1, eventType);
    assert.equal(buttonsOf(context).length, 3);
    assert.equal(context.drafts.length, 0);
    assert.equal(context.reads(), 0);
    await context.webhook(item, true);
    assert.equal(context.sent.length, 1);
    const botMention = payload.event.message.text.mentioned_list[0];
    for (const person of [{ email: "other@example.com" }, { employee_code: "other-code" }]) {
      payload.event.message.text.mentioned_list[0] = { ...botMention, ...person };
      await context.webhook(item);
      assert.equal(context.sent.length, 1);
    }
  }
});

test("server routes link requests without drafts or Sheet reads, including missing configuration", async () => {
  const context = setup();
  await context.webhook(record("@bot cho mình link task"));
  assert.match(textOf(context), /test-sheet\/edit/);
  context.googleSheets.spreadsheetId = "";
  await context.api.processTask(record("@bot link sheet task đâu"));
  assert.match(textOf(context), /Chưa cấu hình/);
  assert.equal(context.reads(), 0);
  assert.equal(context.drafts.length, 0);
});

test("server list replies apply filters, truncate and handle empty, config, auth and read errors", async () => {
  const context = setup();
  await context.webhook(record("@bot list task IN PROGRESS P0 của @An", true));
  assert.match(textOf(context), /17 task/);
  assert.match(textOf(context), /và 2 task nữa/);
  assert.match(textOf(context), /PIC: an@example.com/);
  await context.api.processTask(record("@bot list task DONE"));
  assert.match(textOf(context), /Không có task nào khớp/);
  context.googleSheets.isConfigured = () => false;
  await context.api.processTask(record("@bot list task"));
  assert.match(textOf(context), /chưa sẵn sàng/);
  context.googleSheets.isConfigured = () => true;
  context.googleSheets.isAuthorized = () => false;
  await context.api.processTask(record("@bot list task"));
  assert.match(textOf(context), /quyền share Sheet/);
  context.googleSheets.isAuthorized = () => true;
  context.googleSheets.listTasks = async () => { throw new Error("fake read failure"); };
  await context.api.processTask(record("@bot list task"));
  assert.match(textOf(context), /Chưa thể xử lý/);
  assert.equal(context.patches.at(-1).confirmation.error, "fake read failure");
  assert.equal(context.drafts.length, 0);
});

test("unknown menu has exactly three choices and each click uses the existing webhook path", async () => {
  for (const choice of ["link", "list", "assign"]) {
    const context = setup();
    await context.webhook(record());
    const buttons = buttonsOf(context);
    assert.equal(buttons.length, 3);
    assert.equal(context.drafts.length, 0);
    assert.equal(context.reads(), 0);
    const value = buttons.find((button) => button.value.endsWith(`:${choice}`)).value;
    await context.webhook(click(value, "wrong@example.com"));
    assert.equal(context.sent.length, 1);
    await context.webhook(click(value));
    assert.match(textOf(context), { link: /test-sheet\/edit/, list: /điều kiện nào/, assign: /@bot @PIC/ }[choice]);
    assert.equal(context.sent.at(-1).target.groupId, "group");
    assert.equal(context.sent.at(-1).target.threadId, "thread");
    if (choice === "list") {
      await context.webhook(record("@bot P0"));
      assert.match(textOf(context), /17 task/);
    }
  }
});

test("menu expires, has bounded capacity, and fails closed for missing identity", async () => {
  const context = setup();
  await context.api.processTask(record());
  const value = buttonsOf(context)[0].value;
  await context.webhook(click(value, undefined));
  context.advance();
  await context.webhook(click(value));
  assert.equal(context.patches.at(-1).confirmation.status, "ignored");
  await context.api.processTask(record());
  const old = buttonsOf(context)[0].value;
  for (let index = 0; index < MAX_MENUS; index += 1) await context.api.processTask(record());
  await context.webhook(click(old));
  assert.equal(context.patches.at(-1).confirmation.status, "ignored");
  const current = buttonsOf(context)[0].value;
  await context.webhook({ id: "anonymous", parsed: { kind: "interaction", buttonValue: current } });
  assert.equal(context.patches.at(-1).confirmation.status, "ignored");
});

test("PIC assignments and Task ID updates retain their flow; mention gate and dedupe precede triage", async () => {
  const context = setup();
  await context.webhook(record("@bot @An làm báo cáo, deadline ngày mai", true));
  await context.webhook(record("@bot Đổi status task 5 sang DONE"));
  assert.deepEqual(context.drafts, ["draft", "update"]);
  const ignored = record();
  ignored.payload.event.message.text.mentioned_list = [];
  await context.webhook(ignored);
  await context.webhook(record(), true);
  assert.equal(context.sent.length, 0);
  await context.api.processTask(record(), { skipSheet: true });
  assert.equal(context.sent.length, 0);
  assert.equal(context.reads(), 0);
});

test("intent parser rejects hostile values and keeps existing task grammars", () => {
  const id = "a".repeat(32);
  assert.equal(parseConfirmationButtonValue(`task-intent:${id}:list`).choice, "list");
  for (const value of [`task-intent:${id}:delete`, `task-intent:${id}:link:extra`, "task-intent:__proto__:assign", `task-intent:${id}:link\nattack`, "fb:confirm:123"]) assert.equal(parseConfirmationButtonValue(value), null);
  assert.equal(parseConfirmationButtonValue("task:ack:42").kind, "task_ack");
});

test("filter follow-ups preserve PIC assignments, require mentions and stay sender-only", async () => {
  const context = setup();
  await context.webhook(record());
  await context.webhook(click(buttonsOf(context)[1].value));
  await context.webhook(record("@bot @An làm báo cáo", true));
  assert.deepEqual(context.drafts, ["draft"]);
  const unmentioned = record("@bot P0");
  unmentioned.payload.event.message.text.mentioned_list = [];
  await context.webhook(unmentioned);
  assert.equal(context.reads(), 0);
  const stranger = record("@bot P0");
  stranger.parsed.email = "stranger@example.com";
  stranger.parsed.employeeCode = "stranger";
  await context.webhook(stranger);
  assert.equal(context.reads(), 0);
  await context.webhook(record("@bot PIC @An", true));
  assert.match(textOf(context), /17 task/);
  assert.match(textOf(context), /an@example.com/);
  await context.webhook(record("@bot P0"));
  assert.equal(context.sent.at(-1).message.tag, "interactive_message");
});

test("listTasks uses the existing A2:I read path without writes", async () => {
  const client = new GoogleSheetsClient({ spreadsheetId: "fake", tokenProvider: { isConfigured: () => true, getAccessToken: async () => "fake" } });
  client.readValues = async (range) => {
    assert.equal(range, "Sheet1!A2:I");
    return [["1", "Work", "pic@example.com", "11/20/2026", "P1", "TODO", "created", "updated", "creator@example.com"], [], ["bad"]];
  };
  const tasks = await client.listTasks();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].creator, "creator@example.com");
});


test("Creator list uses sender email and missing identity fails before reading Sheets", async () => {
  const context = setup();
  context.tasks.splice(1);
  context.tasks.push({ ...context.tasks[0], id: 99, creator: "someone@example.com", pic: "sender@example.com" });
  await context.webhook(record("@bot Các task tôi giao"));
  assert.match(textOf(context), /người tạo: sender@example.com/);
  assert.match(textOf(context), /1 task/);
  assert.match(textOf(context), /#1 ·/);
  assert.doesNotMatch(textOf(context), /#99/);
  const missing = record("@bot task tôi giao");
  missing.parsed.email = "";
  await context.webhook(missing);
  assert.match(textOf(context), /Không xác định được email/);
  assert.equal(context.reads(), 1);
  const picMissing = record("@bot task của tôi");
  picMissing.parsed.email = "";
  await context.webhook(picMissing);
  assert.match(textOf(context), /Không xác định được email/);
  assert.equal(context.reads(), 1);
});


test("reported first-person sentence creates a real self-assigned confirmation draft today", async () => {
  const context = setup({ realDrafts: true });
  const item = record("@bot Trong hôm nay tôi cần polish xong bot assign task");
  item.payload.event.message.sender = { email: "sender@example.com", employee_code: "sender" };
  await context.webhook(item);
  const task = [...context.threadSessions.values()][0]?.tasks.get("1");
  assert.ok(task, "must create a task instead of an intent menu");
  assert.equal(task.fields.pic, "sender@example.com");
  assert.equal(task.picEmployeeCode, "sender");
  assert.equal(task.fields.taskContent, "Polish xong bot assign task");
  const [year, month, day] = getReferenceDate().split("-");
  assert.equal(task.fields.deadline, `${month}/${day}/${year}`);
  const card = JSON.stringify(context.sent.at(-1).message);
  assert.match(card, /task:confirm:|Confirm/);
  assert.match(card, /sender@example.com/);
  assert.doesNotMatch(card, /task-intent:/);
  assert.equal(context.reads(), 0);
});

test("unclear self requests still show menus and explicit other PIC wins", async () => {
  for (const text of ["@bot Bot làm được gì?", "@bot chào bot", "@bot tôi cần giúp đỡ"]) {
    const context = setup({ realDrafts: true });
    await context.webhook(record(text));
    assert.equal(buttonsOf(context).length, 3);
    assert.equal(context.threadSessions.size, 0);
  }
  for (const text of ["@bot @An tôi cần bạn làm báo cáo", "@bot tôi giao @An làm báo cáo"]) {
    const context = setup({ realDrafts: true });
    const item = record(text, true);
    item.payload.event.message.sender = { email: "sender@example.com", employee_code: "sender" };
    item.payload.event.message.text.mentioned_list[1].employee_code = "AN";
    await context.webhook(item);
    const task = [...context.threadSessions.values()][0]?.tasks.get("1");
    assert.equal(task.fields.pic, "an@example.com", text);
    assert.equal(task.creatorEmail, "sender@example.com");
    assert.equal(task.picEmployeeCode, "AN");
  }
});

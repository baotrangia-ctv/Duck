import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTaskExtractor, deadlineFromPriority, extractLabeledFields, extractPayloadHints, EXTRACTION_PROMPT, normalizeDeadline, normalizeStatus, parseTaskFields, priorityFromIsoDeadline } from "../src/task-extractor.js";
import { GoogleSheetsClient, buildTaskRow } from "../src/google-sheets.js";
import { isConfirmationClickAuthorized, isTaskAcknowledgementAuthorized } from "../src/confirmation-auth.js";
import {
  SeaTalkClient,
  buildConfirmationMessage,
  buildConfirmedMessage,
  buildTaskAssignmentMessage,
  buildTaskAcknowledgedMessage,
  getDeadlineQuickPickOptions,
} from "../src/seatalk.js";
import { parseConfirmationButtonValue } from "../src/confirmation-routing.js";

test("parseTaskFields reads and normalizes the required JSON fields", () => {
  const result = parseTaskFields('{"pic":"an@example.com","deadline":"09/30/2026","task":"Cập nhật dashboard","status":"DONE"}', "2026-09-19");
  assert.deepEqual(result, {
    pic: "an@example.com",
    deadline: "09/30/2026",
    taskContent: "Cập nhật dashboard",
    priority: null,
    status: "DONE",
  });
});

test("parseTaskFields accepts markdown fences and Vietnamese field names", () => {
  const result = parseTaskFields('```json\n{"PIC":"linh@example.com","deadline":null,"nội dung công việc":"Kiểm tra báo cáo"}\n```');
  assert.deepEqual(result, {
    pic: "linh@example.com",
    deadline: null,
    taskContent: "Kiểm tra báo cáo",
    priority: null,
    status: null,
  });
});

test("status normalization accepts TODO and TO DO", () => {
  assert.equal(normalizeStatus("TODO"), "TODO");
  assert.equal(normalizeStatus("TO DO"), "TODO");
  assert.equal(parseTaskFields('{"task":"Update","status":"TO DO"}').status, "TODO");
});

test("parseTaskFields resolves deadline_expression before the model deadline", () => {
  const result = parseTaskFields(
    '{"task":"Document hướng dẫn deploy web","deadline_expression":"6h chiều nay","deadline":"10/29/2026"}',
    "2026-10-22",
  );
  assert.equal(result.deadline, "10/22/2026");
  assert.equal(result.deadlineExpression, "6h chiều nay");
});

test("LLM prompt includes the deadline expression schema, calibrated examples, and calendar", async () => {
  assert.match(EXTRACTION_PROMPT, /"deadline_expression"/);
  assert.match(EXTRACTION_PROMPT, /"priority_reason"/);
  assert.match(EXTRACTION_PROMPT, /"TODO" \| "IN PROGRESS" \| "DONE" \| "NOT DO"/);
  assert.match(EXTRACTION_PROMPT, /message không nêu trạng thái, trả "TODO" hoặc null/);
  assert.match(EXTRACTION_PROMPT, /@bot @userA 6h chiều nay document/);
  assert.match(EXTRACTION_PROMPT, /10\/26\/2026/);
  assert.match(EXTRACTION_PROMPT, /10\/31\/2026/);

  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: "{\"task\":\"Example\"}" } }] }),
      text: async () => "{\"task\":\"Example\"}",
    };
  };

  try {
    for (const provider of ["compass", "chatflow"]) {
      const extractor = createTaskExtractor({
        provider,
        compassApiKey: "mock-key",
        chatflowUrl: "https://chatflow.invalid",
        chatflowToken: "mock-token",
        referenceDate: "2026-10-22",
      });
      await extractor.extract("Cập nhật tài liệu", { event_type: "message" });
      const body = JSON.parse(requests.at(-1).options.body);
      const prompt = provider === "compass" ? body.messages[0].content : body.query;
      assert.match(prompt, /2026-10-22 \(Thứ Năm\)/);
      assert.match(prompt, /2026-10-23 \(Thứ Sáu\)/);
      assert.match(prompt, /2026-11-05 \(Thứ Năm\)/);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("extractLabeledFields handles rule-based fallback", () => {
  const result = extractLabeledFields("PIC: an@example.com; deadline: 30/09; nội dung công việc: cập nhật dashboard", "2026-09-19");
  assert.deepEqual(result, {
    pic: "an@example.com",
    deadline: "09/30/2026",
    taskContent: "cập nhật dashboard",
    priority: null,
    status: null,
  });
});

test("rules provider keeps the message as task content without inventing fields", async () => {
  const extractor = createTaskExtractor({ provider: "rules", referenceDate: "2026-09-19" });
  const result = await extractor.extract("Cần cập nhật dashboard trước 25/09/2026", { event_type: "message" });
  assert.deepEqual(result, {
    pic: null,
    deadline: "09/25/2026",
    taskContent: "Cập nhật dashboard",
    priority: "P2",
    status: "TODO",
    source: "rules",
  });
});

test("priority defaults to P2 when no deadline is available", async () => {
  const extractor = createTaskExtractor({ provider: "rules" });
  const result = await extractor.extract("Cập nhật tài liệu hướng dẫn", { event_type: "message" });
  assert.equal(result.priority, "P2");
  assert.equal(result.status, "TODO");
  assert.match(result.deadline, /^\d{2}\/\d{2}\/\d{4}$/);
});

test("rules provider cleans the original deadline extraction case", async () => {
  const text = "@bot @userA 6h chiều nay document cho anh hướng dẫn deploy web nhé";
  const payload = {
    event: {
      message: {
        text: {
          plain_text: text,
          mentioned_list: [
            { username: "bot", location: 0, length: 4 },
            { username: "userA", email: "userA@example.com", location: 5, length: 6 },
          ],
        },
      },
    },
  };
  const extractor = createTaskExtractor({ provider: "rules", referenceDate: "2026-10-22" });
  const result = await extractor.extract(text, payload);
  assert.deepEqual(result, {
    pic: "userA@example.com",
    deadline: "10/22/2026",
    taskContent: "Document hướng dẫn deploy web",
    priority: "P0",
    status: "TODO",
    source: "rules",
  });
});

test("LLM task content takes precedence over the payload hint", async () => {
  const text = "@bot @userA 6h chiều nay document cho anh hướng dẫn deploy web nhé";
  const payload = {
    event: {
      message: {
        text: {
          plain_text: text,
          mentioned_list: [
            { username: "bot", location: 0, length: 4 },
            { username: "userA", email: "userA@example.com", location: 5, length: 6 },
          ],
        },
      },
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: JSON.stringify({
      task: "LLM cleaned task content",
      pic: null,
      deadline_expression: "6h chiều nay",
      deadline: null,
      priority: null,
      status: null,
    }) } }] }),
  });

  try {
    const extractor = createTaskExtractor({
      provider: "compass",
      compassApiKey: "mock-key",
      referenceDate: "2026-10-22",
    });
    const result = await extractor.extract(text, payload);
    assert.equal(result.taskContent, "LLM cleaned task content");
    assert.equal(result.deadline, "10/22/2026");
    assert.equal(result.priority, "P0");
    assert.equal(result.pic, "userA@example.com");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mock LLM resolves the original case from deadline_expression when deadline is null", async () => {
  const text = "@bot @userA 6h chiều nay document cho anh hướng dẫn deploy web nhé";
  const payload = {
    event: {
      message: {
        text: {
          plain_text: text,
          mentioned_list: [
            { username: "bot", location: 0, length: 4 },
            { username: "userA", email: "userA@example.com", location: 5, length: 6 },
          ],
        },
      },
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: JSON.stringify({
      task: "Document hướng dẫn deploy web",
      pic: null,
      deadline_expression: "6h chiều nay",
      deadline: null,
      priority: null,
      priority_reason: "from_deadline",
      status: null,
    }) } }] }),
  });

  try {
    const extractor = createTaskExtractor({
      provider: "compass",
      compassApiKey: "mock-key",
      referenceDate: "2026-10-22",
    });
    const result = await extractor.extract(text, payload);
    assert.deepEqual(result, {
      pic: "userA@example.com",
      deadline: "10/22/2026",
      taskContent: "Document hướng dẫn deploy web",
      priority: "P0",
      status: "TODO",
      source: "compass",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("LLM status is used only when the message explicitly names a status", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: JSON.stringify({
      task: "Cập nhật tài liệu hướng dẫn",
      status: "IN PROGRESS",
    }) } }] }),
  });

  try {
    const extractor = createTaskExtractor({
      provider: "compass",
      compassApiKey: "mock-key",
      referenceDate: "2026-10-22",
    });
    const task = await extractor.extract("Cập nhật tài liệu hướng dẫn", { event_type: "message" });
    assert.equal(task.status, "TODO");

    const revision = await extractor.extract("đổi deadline sang 30/09/2026", { event_type: "message" }, {
      context: {
        fields: {
          pic: "an@example.com",
          taskContent: "Cập nhật dashboard",
          deadline: "09/25/2026",
          priority: "P2",
          status: "DONE",
        },
      },
    });
    assert.equal(revision.status, "DONE");

    const explicit = await extractor.extract("Cập nhật tài liệu hướng dẫn, status: IN PROGRESS", { event_type: "message" });
    assert.equal(explicit.status, "IN PROGRESS");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rules provider derives priority from deadline unless the user labels it", async () => {
  const cases = [
    ["10/22/2026", "P0"],
    ["10/23/2026", "P0"],
    ["10/25/2026", "P1"],
    ["10/27/2026", "P2"],
    ["10/21/2026", "P0"],
    ["10/22/2026", "P2", "priority: P2; "],
  ];

  for (const [deadline, expectedPriority, prefix = ""] of cases) {
    const extractor = createTaskExtractor({ provider: "rules", referenceDate: "2026-10-22" });
    const result = await extractor.extract(
      `${prefix}deadline: ${deadline.slice(3, 5)}/${deadline.slice(0, 2)}/${deadline.slice(6)}; nội dung công việc: kiểm tra build`,
      { event_type: "message" },
    );
    assert.equal(result.deadline, deadline);
    assert.equal(result.priority, expectedPriority, `deadline ${deadline} with ${prefix || "no priority label"}`);
  }
});

test("rules extraction matches every deadline and task in the few-shot examples", async () => {
  const examples = [
    ["@bot @userA 6h chiều nay document cho anh hướng dẫn deploy web nhé", "10/22/2026", "P0", "Document hướng dẫn deploy web"],
    ["@userA fix bug login trước 9h sáng mai", "10/23/2026", "P0", "Fix bug login"],
    ["@userA làm report doanh thu thứ 6 này", "10/23/2026", "P0", "Làm report doanh thu"],
    ["@userA review PR thứ 2 tuần sau", "10/26/2026", "P2", "Review PR"],
    ["@userA update dashboard trong tuần này", "10/23/2026", "P0", "Update dashboard"],
    ["@userA gấp! sửa crash client", "10/22/2026", "P0", "Sửa crash client"],
    ["@userA viết tài liệu API, không gấp", "10/29/2026", "P2", "Viết tài liệu API"],
    ["@userA test build 25/10", "10/25/2026", "P1", "Test build"],
    ["@userA deploy staging 3 ngày nữa", "10/25/2026", "P1", "Deploy staging"],
    ["@userA báo cáo cuối tháng, priority P1", "10/31/2026", "P1", "Báo cáo"],
  ];

  const extractor = createTaskExtractor({ provider: "rules", referenceDate: "2026-10-22" });
  for (const [message, deadline, priority, taskContent] of examples) {
    const result = await extractor.extract(message, { event_type: "message" });
    assert.equal(result.deadline, deadline, message);
    assert.equal(result.priority, priority, message);
    assert.equal(result.taskContent, taskContent, message);
  }
});

test("extraction eval fixtures include 40 cases with field expectations", () => {
  const cases = JSON.parse(readFileSync(new URL("./fixtures/extraction-cases.json", import.meta.url), "utf8"));
  assert.ok(cases.length >= 40);
  for (const item of cases) {
    assert.equal(typeof item.message, "string");
    assert.ok(item.message.length > 0);
    assert.match(item.deadline, /^\d{2}\/\d{2}\/\d{4}$/);
    assert.ok(["P0", "P1", "P2"].includes(item.priority));
    assert.equal(typeof item.task, "string");
    assert.ok(item.task.length > 0);
  }
});

test("rules provider matches every extraction eval fixture", async () => {
  const cases = JSON.parse(readFileSync(new URL("./fixtures/extraction-cases.json", import.meta.url), "utf8"));
  const extractor = createTaskExtractor({ provider: "rules", referenceDate: "2026-10-22" });

  for (const item of cases) {
    const result = await extractor.extract(item.message, { event_type: "message" });
    assert.equal(result.deadline, item.deadline, item.message);
    assert.equal(result.priority, item.priority, item.message);
    assert.equal(result.taskContent, item.task, item.message);
  }
});

test("package exposes the extraction evaluation script", () => {
  const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(packageJson.scripts["eval:extract"], "node test/eval-extract");
});

test("priority follows the policy for ISO deadlines", () => {
  assert.equal(priorityFromIsoDeadline("2026-09-18", "2026-09-18"), "P0");
  assert.equal(priorityFromIsoDeadline("2026-09-20", "2026-09-18"), "P1");
  assert.equal(priorityFromIsoDeadline("2026-09-25", "2026-09-18"), "P2");
  assert.equal(priorityFromIsoDeadline("18/09", "2026-09-18"), null);
});

test("payload hints extract the assigned email and normalize a natural Vietnamese deadline", () => {
  const text = "@Duck_Test giao cho @Chung Anh (Lemon) 🍋 lấy snack trước 4h chiều nay";
  const payload = {
    event: {
      message: {
        text: {
          plain_text: text,
          mentioned_list: [
            { username: "Duck_Test", location: 0, length: 10 },
            { username: "Chung Anh (Lemon) 🍋", email: "chung@example.com", employee_code: "517814", location: 20, length: 21 },
          ],
        },
      },
    },
  };
  assert.deepEqual(extractPayloadHints(text, payload, "2026-09-19"), {
    pic: "chung@example.com",
    deadline: "09/19/2026",
    taskContent: "Lấy snack",
    status: null,
  });
});

test("deadline normalization resolves the nearest future date from partial dates", () => {
  assert.equal(normalizeDeadline("18/9", "2026-09-19"), "09/18/2027");
  assert.equal(normalizeDeadline("ngày 18", "2026-09-19"), "10/18/2026");
  assert.equal(normalizeDeadline("thứ 2 tuần sau", "2026-09-19"), "09/21/2026");
  assert.equal(normalizeDeadline("tuần sau", "2026-09-19"), "09/25/2026");
  assert.equal(normalizeDeadline("trong tuần sau", "2026-09-19"), "09/25/2026");
  assert.equal(normalizeDeadline("tuần sau", "2026-09-19", "25/09/2026"), "09/24/2026");
  assert.equal(normalizeDeadline("trong tuần này", "2026-09-19", "18/09/2026"), "09/17/2026");
});

test("payload hints resolve natural deadline expressions without fixed prefixes", () => {
  const cases = [
    ["6h chiều nay document xong", "10/22/2026"],
    ["6h chieu nay document xong", "10/22/2026"],
    ["trước 9h sáng mai fix login", "10/23/2026"],
    ["lúc 6h tối mai review", "10/23/2026"],
    ["đến 17h hôm nay build", "10/22/2026"],
    ["sáng nay chốt", "10/22/2026"],
    ["hôm qua", "10/21/2026"],
    ["hôm kia", "10/20/2026"],
    ["cuối ngày", "10/22/2026"],
    ["EOD", "10/22/2026"],
    ["COB", "10/22/2026"],
    ["cuối tuần", "10/25/2026"],
    ["đầu tuần sau", "10/26/2026"],
    ["giữa tuần sau", "10/28/2026"],
    ["cuối tháng", "10/31/2026"],
    ["cuoi thang", "10/31/2026"],
    ["dau thang sau", "11/01/2026"],
    ["3 ngày nữa", "10/25/2026"],
    ["sau 2 tuần", "11/05/2026"],
    ["sau 1 tháng", "11/22/2026"],
    ["từ ngày 20 đến 25/10", "10/25/2026"],
    ["20-25/10", "10/25/2026"],
    ["thứ 6 này", "10/23/2026"],
    ["t6 tuan sau", "10/30/2026"],
    ["sau 3 ngay", "10/25/2026"],
    ["ngày mai", "10/23/2026"],
  ];

  for (const [message, expected] of cases) {
    assert.equal(
      extractPayloadHints(message, {}, "2026-10-22").deadline,
      expected,
      message,
    );
  }
});

test("payload hints parse a natural deadline revision for Sheet updates", () => {
  assert.equal(
    extractPayloadHints("Đổi deadline sang thứ 2 tuần sau", {}, "2026-09-22").deadline,
    "09/28/2026",
  );
  assert.equal(
    extractPayloadHints("Đổi deadline task #18 sang thứ 2 tuần sau", {}, "2026-09-22").deadline,
    "09/28/2026",
  );
});

test("priority maps to a deadline when no explicit date is available", () => {
  assert.equal(deadlineFromPriority("P0", "2026-09-19"), "09/19/2026");
  assert.equal(deadlineFromPriority("P1", "2026-09-19"), "09/22/2026");
  assert.equal(deadlineFromPriority("P2", "2026-09-19"), "09/26/2026");
  assert.equal(extractLabeledFields("priority: P1; nội dung công việc: cập nhật dashboard", "2026-09-19").deadline, "09/22/2026");
});

test("rules provider infers urgent priority and today's deadline", async () => {
  const extractor = createTaskExtractor({ provider: "rules" });
  const result = await extractor.extract("Làm gấp giúp anh tối ưu client", { event_type: "message" });
  assert.equal(result.priority, "P0");
  const today = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Ho_Chi_Minh", month: "2-digit", day: "2-digit", year: "numeric" }).format(new Date());
  assert.equal(result.deadline, today);
});

test("payload hints read a date introduced by a completion phrase", () => {
  const text = "mình sẽ hoàn thành báo cáo vào ngày 18/9";
  const payload = { event: { sender: { email: "sender@example.com" }, message: { text: { plain_text: text, mentioned_list: [] } } } };
  assert.equal(extractPayloadHints(text, payload, "2026-09-19").deadline, "09/18/2027");
});

test("payload hints assign self-owned tasks to the sender email", () => {
  const text = "@Duck_Test mình sẽ cập nhật dashboard trước ngày 18";
  const payload = {
    event: {
      sender: { email: "sender@example.com" },
      message: {
        text: {
          plain_text: text,
          mentioned_list: [{ username: "Duck_Test", location: 0, length: 10 }],
        },
      },
    },
  };
  assert.equal(extractPayloadHints(text, payload, "2026-09-19").pic, "sender@example.com");
  assert.equal(extractPayloadHints(text, payload, "2026-09-19").deadline, "10/18/2026");
});

test("payload hints recognize an explicit self-assignment", () => {
  const text = "giao cho tôi kiểm tra báo cáo trước ngày 18";
  const payload = { event: { sender: { email: "sender@example.com" }, message: { text: { plain_text: text, mentioned_list: [] } } } };
  assert.equal(extractPayloadHints(text, payload, "2026-09-19").pic, "sender@example.com");
});

test("payload hints support the actual SeaTalk event.email and text.content shape", () => {
  const text = "Hãy log task cho tôi trước thứ 2 tuần sau phải optimize xong client performance của SAP";
  const payload = {
    event: {
      employee_code: "517816",
      email: "giabao.tran@garena.vn",
      message: { text: { content: text } },
    },
  };
  assert.deepEqual(extractPayloadHints(text, payload, "2026-09-19"), {
    pic: "giabao.tran@garena.vn",
    deadline: "09/21/2026",
    taskContent: "Optimize xong client performance của SAP",
    status: null,
  });
});

test("payload hints choose the mentioned assignee from the actual group-chat shape", () => {
  const botMention = "@Duck_Test";
  const otherMention = "@Other";
  const assigneeMention = "@Chung Anh (Lemon) 🍋";
  const text = `${botMention} ${otherMention} Hãy log task cho ${assigneeMention} trước thứ 2 tuần sau phải optimize xong client performance của Dig`;
  const payload = {
    event: {
      message: {
        sender: { email: "giabao.tran@garena.vn" },
        text: {
          plain_text: text,
          mentioned_list: [
            { username: "Duck_Test", email: "", location: text.indexOf(botMention), length: botMention.length },
            { username: "Other", email: "other@example.com", location: text.indexOf(otherMention), length: otherMention.length },
            { username: "Chung Anh (Lemon) 🍋", email: "chunganh.nguyenthi_ctv@garena.vn", location: text.indexOf(assigneeMention), length: assigneeMention.length },
          ],
        },
      },
    },
  };
  assert.deepEqual(extractPayloadHints(text, payload, "2026-09-19"), {
    pic: "chunganh.nguyenthi_ctv@garena.vn",
    deadline: "09/21/2026",
    taskContent: "Optimize xong client performance của Dig",
    status: null,
  });
});

test("task row follows the Google Sheet A-I contract", () => {
  assert.deepEqual(buildTaskRow({
    id: 7,
    task: "Cập nhật dashboard",
    pic: "an@example.com",
    deadline: "09/30/2026",
    priority: "P1",
    status: "IN PROGRESS",
    createdAt: "2026-09-19T08:00:00.000Z",
    updatedAt: "2026-09-19T08:00:00.000Z",
    creator: "Creator@Example.com",
  }), [[
    7,
    "Cập nhật dashboard",
    "an@example.com",
    "09/30/2026",
    "P1",
    "IN PROGRESS",
    "2026-09-19T08:00:00.000Z",
    "2026-09-19T08:00:00.000Z",
    "creator@example.com",
  ]]);
  assert.equal(buildTaskRow({ task: "New task" })[0][5], "TODO");
});

test("Google Sheets client accepts a spreadsheet URL as the ID", () => {
  const client = new GoogleSheetsClient({
    spreadsheetId: "https://docs.google.com/spreadsheets/d/abc123_XYZ/edit#gid=0",
    tokenProvider: {
      isConfigured: () => true,
      getAccountEmail: () => "sheets@example.com",
      getAccessToken: async () => "access-token",
    },
  });
  assert.equal(client.spreadsheetId, "abc123_XYZ");
  assert.equal(client.range, "A:I");
  assert.equal(client.isConfigured(), true);
});

test("Google Sheets client requires a configured service account token provider", () => {
  const client = new GoogleSheetsClient({
    spreadsheetId: "sheet-id",
    tokenProvider: { isConfigured: () => false },
  });
  assert.equal(client.isConfigured(), false);
  assert.equal(client.isAuthorized(), false);
});

test("rules extractor preserves draft context when a user only changes the deadline", async () => {
  const extractor = createTaskExtractor({ provider: "rules" });
  const result = await extractor.extract("đổi deadline sang 30/09/2026", {
    event: { email: "an@example.com", message: { text: { content: "đổi deadline sang 30/09/2026" } } },
  }, {
    context: {
      fields: {
        pic: "an@example.com",
        taskContent: "Cập nhật dashboard",
        deadline: "09/25/2026",
        priority: "P2",
        status: "IN PROGRESS",
      },
      history: ["giao cho tôi cập nhật dashboard trước 25/09/2026"],
    },
  });
  assert.deepEqual(result, {
    pic: "an@example.com",
    deadline: "09/30/2026",
    taskContent: "Cập nhật dashboard",
    priority: "P2",
    status: "IN PROGRESS",
    source: "rules",
  });
});

test("rules extractor changes only priority when a user only changes priority", async () => {
  const extractor = createTaskExtractor({ provider: "rules" });
  const result = await extractor.extract("Priority phải là P1", {
    event: { email: "an@example.com", message: { text: { content: "Priority phải là P1" } } },
  }, {
    context: {
      fields: {
        pic: "an@example.com",
        taskContent: "Cập nhật dashboard",
        deadline: "09/25/2026",
        priority: "P2",
        status: "IN PROGRESS",
      },
      history: ["giao cho tôi cập nhật dashboard trước 25/09/2026"],
    },
  });
  assert.deepEqual(result, {
    pic: "an@example.com",
    deadline: "09/25/2026",
    taskContent: "Cập nhật dashboard",
    priority: "P1",
    status: "IN PROGRESS",
    source: "rules",
  });
});

test("rules extractor accepts deadline là Thứ 2 without resetting other fields", async () => {
  const extractor = createTaskExtractor({ provider: "rules", referenceDate: "2026-09-19" });
  const result = await extractor.extract("deadline là Thứ 2", {
    event: { email: "an@example.com", message: { text: { content: "deadline là Thứ 2" } } },
  }, {
    context: {
      fields: {
        pic: "an@example.com",
        taskContent: "Cập nhật dashboard",
        deadline: "09/25/2026",
        priority: "P1",
        status: "IN PROGRESS",
      },
      history: ["priority P1 cho task cập nhật dashboard"],
    },
  });
  assert.deepEqual(result, {
    pic: "an@example.com",
    deadline: "09/21/2026",
    taskContent: "Cập nhật dashboard",
    priority: "P1",
    status: "IN PROGRESS",
    source: "rules",
  });
});

test("SeaTalk client sends a confirmation card to a single-chat recipient", async () => {
  const requests = [];
  const client = new SeaTalkClient({
    accessToken: "access-token",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, status: 200, json: async () => ({ code: 0, message_id: "card-1" }) };
    },
  });
  await client.sendConfirmation({ employeeCode: "517816" }, {
    task: "Cập nhật dashboard",
    pic: "an@example.com",
    deadline: "09/30/2026",
    priority: "P1",
  }, "task:confirm:draft-1");

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://openapi.seatalk.io/messaging/v2/single_chat");
  const body = JSON.parse(requests[0].options.body);
  assert.equal(body.employee_code, "517816");
  assert.equal(body.message.tag, "interactive_message");
  assert.deepEqual(body.message.interactive_message.elements[4], {
    element_type: "button",
    button: {
      button_type: "callback",
      text: "Xác nhận",
      value: "task:confirm:draft-1",
    },
  });
  assert.match(body.message.interactive_message.elements[1].description.text, /\*\*PIC:\*\* an@example.com/);
  assert.match(body.message.interactive_message.elements[1].description.text, /\*\*Deadline:\*\* 09\/30\/2026/);
  assert.equal(body.message.interactive_message.elements[1].description.format, 1);
  assert.equal(buildConfirmationMessage({ task: "x" }, "v").tag, "interactive_message");
});

test("SeaTalk sends an interactive confirmation into the source group thread", async () => {
  const requests = [];
  const client = new SeaTalkClient({
    accessToken: "access-token",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, status: 200, json: async () => ({ code: 0, message_id: "group-card-1" }) };
    },
  });

  await client.sendGroupChat(
    "group-1",
    buildConfirmationMessage({ task: "Cập nhật dashboard" }, "task:confirm:draft-1"),
    "thread-1",
  );

  const body = JSON.parse(requests[0].options.body);
  assert.equal(requests[0].url, "https://openapi.seatalk.io/messaging/v2/group_chat");
  assert.equal(body.group_id, "group-1");
  assert.equal(body.message.thread_id, "thread-1");
  assert.equal(body.message.interactive_message.elements[4].button.text, "Xác nhận");
  assert.equal(body.message.interactive_message.elements[4].button.button_type, "callback");
});

test("SeaTalk confirmation card marks the current priority and exposes deadline quick picks", () => {
  const tomorrow = getDeadlineQuickPickOptions()[1].date;
  const message = buildConfirmationMessage({
    pic: "an@example.com",
    task: "Cập nhật dashboard",
    deadline: tomorrow,
    priority: "P1",
  }, "task:confirm:draft-1");
  const elements = message.interactive_message.elements;

  assert.equal(elements[1].description.format, 1);
  assert.match(elements[1].description.text, /^\*\*PIC:\*\*/);
  assert.match(elements[1].description.text, /\*\*Nội dung Task:\*\* Cập nhật dashboard/);
  assert.equal(elements[2].button_group.length, 3);
  assert.deepEqual(elements[2].button_group.map((button) => button.value), [
    "task:deadline:draft-1:today",
    "task:deadline:draft-1:tomorrow",
    "task:deadline:draft-1:weekend",
  ]);
  assert.match(elements[2].button_group[1].text, /^✅ /);
  assert.deepEqual(elements[3].button_group.map((button) => button.text), ["P0", "✅ P1", "P2"]);
});

test("SeaTalk builds a confirmed card with only the final button", () => {
  const message = buildConfirmedMessage({
    pic: "an@example.com",
    task: "Cập nhật dashboard",
    deadline: "09/30/2026",
    priority: "P1",
  }, "draft-1");
  const elements = message.interactive_message.elements;

  assert.equal(elements.length, 3);
  assert.equal(elements[2].element_type, "button");
  assert.equal(elements[2].button.text, "✅ Đã gửi thông tin công việc cho PIC");
  assert.equal(elements[2].button.value, "task:confirmed:draft-1");
});

test("SeaTalk client updates an interactive message in place", async () => {
  const requests = [];
  const client = new SeaTalkClient({
    accessToken: "access-token",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, status: 200, json: async () => ({ code: 0 }) };
    },
  });
  const message = buildConfirmationMessage({ task: "Updated" }, "task:confirm:draft-1");
  await client.updateInteractiveMessage("message-1", message);

  assert.equal(requests[0].url, "https://openapi.seatalk.io/messaging/v2/update");
  assert.deepEqual(JSON.parse(requests[0].options.body), { message_id: "message-1", message });
});

test("confirmation button routing separates confirm, priority, and deadline actions", () => {
  assert.deepEqual(parseConfirmationButtonValue("task:ack:42"), { kind: "task_ack", taskId: 42 });
  assert.equal(parseConfirmationButtonValue("task:ack:abc"), null);
  assert.equal(parseConfirmationButtonValue("task:ack:42:extra"), null);
  assert.deepEqual(parseConfirmationButtonValue("task:confirm:draft-1"), {
    kind: "confirm",
    draftId: "draft-1",
  });
  assert.deepEqual(parseConfirmationButtonValue("task:confirmed:draft-1"), {
    kind: "confirmed",
    draftId: "draft-1",
  });
  assert.deepEqual(parseConfirmationButtonValue("task:priority:draft-1:P1"), {
    kind: "priority",
    draftId: "draft-1",
    value: "P1",
  });
  assert.deepEqual(parseConfirmationButtonValue("task:deadline:draft-1:+7d"), {
    kind: "deadline",
    draftId: "draft-1",
    value: "+7d",
  });
  assert.equal(parseConfirmationButtonValue("task:priority:draft-1:P3"), null);
  assert.equal(parseConfirmationButtonValue("other:confirm:draft-1"), null);
});

test("confirmation authorization allows the creator, rejects another identity, and fails open without clicker identity", () => {
  const creator = {
    creatorEmail: "creator@example.com",
    creatorEmployeeCode: "517816",
    creatorSeatalkId: "9252293287",
  };

  assert.equal(isConfirmationClickAuthorized({ parsed: {
    email: "creator@example.com",
    employeeCode: "different-code",
    senderId: "different-seatalk-id",
  } }, creator), true);
  assert.equal(isConfirmationClickAuthorized({ parsed: {
    email: "other@example.com",
    employeeCode: "517816",
    senderId: "9252293287",
  } }, creator), false);
  assert.equal(isConfirmationClickAuthorized({ parsed: {
    email: null,
    employeeCode: null,
    senderId: null,
  } }, creator), true);
});

test("task acknowledgement authorization is fail-closed and PIC-only", () => {
  const row = { pic: "pic@example.com", creator: "creator@example.com" };
  assert.equal(isTaskAcknowledgementAuthorized({ parsed: { email: "pic@example.com" } }, row), true);
  assert.equal(isTaskAcknowledgementAuthorized({ parsed: { email: "creator@example.com" } }, row), false);
  assert.equal(isTaskAcknowledgementAuthorized({ parsed: { email: "other@example.com" } }, row), false);
  assert.equal(isTaskAcknowledgementAuthorized({ parsed: {} }, row), false);
  assert.equal(isTaskAcknowledgementAuthorized({ parsed: { email: "pic@example.com" } }, { pic: "" }), false);
});

test("SeaTalk sends a TODO assignment card and replaces it with an acknowledged card", async () => {
  const message = buildTaskAssignmentMessage({
    taskId: 42,
    task: "Cập nhật dashboard",
    pic: "an@example.com",
    deadline: "09/30/2026",
    priority: "P1",
  });

  assert.equal(message.tag, "interactive_message");
  assert.match(message.interactive_message.elements[1].description.text, /Sheet Task ID:\*\* #42/);
  assert.match(message.interactive_message.elements[1].description.text, /Status:\*\* TODO/);
  assert.equal(message.interactive_message.elements[2].button.text, "Xác nhận nhận task");
  assert.equal(message.interactive_message.elements[2].button.value, "task:ack:42");

  const acknowledged = buildTaskAcknowledgedMessage({
    taskId: 42,
    task: "Cập nhật dashboard",
    pic: "an@example.com",
    deadline: "09/30/2026",
    priority: "P1",
    status: "IN PROGRESS",
  });
  assert.equal(acknowledged.interactive_message.elements[0].title.text, "✅ Đã nhận task");
  assert.equal(acknowledged.interactive_message.elements.length, 2);

  const requests = [];
  const client = new SeaTalkClient({
    accessToken: "access-token",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, status: 200, json: async () => ({ code: 0, message_id: "assignment-card" }) };
    },
  });
  await client.sendSingleChat("pic-code", message);
  assert.equal(JSON.parse(requests[0].options.body).message.tag, "interactive_message");
});

test("chat dates remain day-first while model output is month-first", () => {
  assert.equal(normalizeDeadline("5/6/2026", "2026-01-01"), "06/05/2026");
  assert.equal(normalizeDeadline("18/9/2026", "2026-01-01"), "09/18/2026");
  assert.equal(parseTaskFields('{"deadline":"05/06/2026"}').deadline, "05/06/2026");
  assert.equal(parseTaskFields('{"deadline":"02/30/2026"}').deadline, null);
});


test("provider deadlines retain day-first, ISO and relative input with strict US precedence", () => {
  for (const [deadline, expected] of [
    ["25/10/2026", "10/25/2026"], ["25/10", "10/25/2026"],
    ["10/25/2026", "10/25/2026"], ["2026-10-25", "10/25/2026"],
    ["ngày mai", "10/23/2026"], ["05/10/2026", "05/10/2026"],
  ]) {
    assert.equal(parseTaskFields(JSON.stringify({ deadline, priority: "P2" }), "2026-10-22").deadline, expected, deadline);
  }
});


const calendarPeriodCases = [
  ["cuối tháng", "10/31/2026"], ["cuối tháng này", "10/31/2026"],
  ["cuối tháng sau", "11/30/2026"], ["cuối tháng trước", "09/30/2026"],
  ["cuoi thang", "10/31/2026"], ["hết tháng", "10/31/2026"], ["trước hết tháng", "10/31/2026"],
  ["cuối tháng 11", "11/30/2026"], ["cuối tháng 12/2026", "12/31/2026"],
  ["cuối quý", "12/31/2026"], ["cuối quý này", "12/31/2026"], ["cuối quý sau", "03/31/2027"],
  ["cuối năm", "12/31/2026"], ["cuối năm nay", "12/31/2026"], ["cuối năm sau", "12/31/2027"],
  ["hết năm", "12/31/2026"], ["đầu năm sau", "01/01/2027"], ["giữa năm", "06/30/2026"],
  ["đầu tháng sau", "11/01/2026"], ["giữa tháng sau", "11/15/2026"],
  ["cuối tháng 2/2028", "02/29/2028"], ["cuoi quy sau", "03/31/2027"],
  ["het nam sau", "12/31/2027"], ["cuối năm trước", "12/31/2025"],
  ["cuối tháng 2 năm 2028", "02/29/2028"], ["giữa quý này", "11/15/2026"],
];

test("calendar periods resolve identically in direct parsing, provider fallback and rules extraction", async (t) => {
  const extractor = createTaskExtractor({ provider: "rules", referenceDate: "2026-10-22" });
  for (const [phrase, expected] of calendarPeriodCases) {
    await t.test(phrase, async () => {
      assert.equal(normalizeDeadline(phrase, "2026-10-22"), expected);
      assert.equal(parseTaskFields(JSON.stringify({ deadline: phrase }), "2026-10-22").deadline, expected);
      const result = await extractor.extract(`Làm báo cáo, deadline: ${phrase}`, {});
      assert.equal(result.deadline, expected);
    });
  }
});

test("calendar period selection honors explicit labels, times, leap years and rollovers", async () => {
  const extractor = createTaskExtractor({ provider: "rules", referenceDate: "2026-10-22" });
  for (const [text, expected] of [
    ["@userA báo cáo cuối năm, priority P1", "12/31/2026"],
    ["khởi động 24/10, deadline: cuối năm", "12/31/2026"],
    ["báo cáo cuối năm, deadline: 25/10", "10/25/2026"],
    ["báo cáo hạn chót cuối tháng 11 lúc 17h", "11/30/2026"],
    ["báo cáo trước hết tháng", "10/31/2026"],
    ["báo cáo cuối tuần", "10/25/2026"], ["báo cáo cuối ngày", "10/22/2026"],
  ]) assert.equal((await extractor.extract(text, {})).deadline, expected, text);
  assert.equal(normalizeDeadline("cuối tháng sau", "2026-12-22"), "01/31/2027");
  assert.equal(normalizeDeadline("cuối quý sau", "2026-12-22"), "03/31/2027");
  assert.equal(normalizeDeadline("cuối tháng", "2028-02-20"), "02/29/2028");
  assert.equal(normalizeDeadline("cuối quý", "2026-04-01"), "06/30/2026");
  assert.equal(parseTaskFields(JSON.stringify({ deadline: "05/10/2026" }), "2026-10-22").deadline, "05/10/2026");
});

test("long-lived rules extractors use the Vietnam reference month at message time", async () => {
  const RealDate = globalThis.Date;
  let instant = "2026-10-31T16:59:00Z";
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [instant])); }
    static now() { return RealDate.parse(instant); }
  };
  try {
    const extractor = createTaskExtractor({ provider: "rules" });
    instant = "2026-10-31T17:01:00Z";
    assert.equal((await extractor.extract("báo cáo cuối tháng", {})).deadline, "11/30/2026");
  } finally {
    globalThis.Date = RealDate;
  }
});

test("mock provider resolves calendar expressions and includes calendar anchors", async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const [phrase, expected] of [["cuối tháng 11", "11/30/2026"], ["cuối quý sau", "03/31/2027"], ["cuối năm", "12/31/2026"]]) {
      for (const data of [{ deadline_expression: phrase, deadline: null }, { deadline: phrase }, { deadline_expression: phrase, deadline: "01/01/2000" }]) {
        globalThis.fetch = async (url, options) => {
          const prompt = JSON.parse(options.body).messages[0].content;
          assert.match(prompt, /cuối tháng: 10\/31\/2026/);
          assert.match(prompt, /cuối quý: 12\/31\/2026/);
          assert.match(prompt, /cuối năm: 12\/31\/2026/);
          assert.match(prompt, /giữa năm là 06\/30/);
          return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ task: "Báo cáo", ...data }) } }] }) };
        };
        const extractor = createTaskExtractor({ provider: "compass", compassApiKey: "fake", referenceDate: "2026-10-22" });
        assert.equal((await extractor.extract("báo cáo", {})).deadline, expected);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("rules extractor cleans first-person work and Trong hôm nay with sender PIC", async () => {
  const extractor = createTaskExtractor({ provider: "rules", referenceDate: "2026-10-22" });
  for (const text of ["Trong hôm nay tôi cần polish xong bot assign task", "trong hom nay toi can polish xong bot assign task"]) {
    const fields = await extractor.extract(text, { event: { message: { sender: { email: "sender@example.com", employee_code: "sender" } } } });
    assert.equal(fields.pic, "sender@example.com");
    assert.equal(fields.deadline, "10/22/2026");
    assert.equal(fields.taskContent, "Polish xong bot assign task");
    assert.equal(fields.priority, "P0");
  }
});


test("first-person ownership never overrides explicit email or labeled PIC", async () => {
  const extractor = createTaskExtractor({ provider: "rules", referenceDate: "2026-10-22" });
  for (const text of ["PIC: other@example.com; tôi cần sửa bot hôm nay", "other@example.com tôi cần bạn sửa bot hôm nay"]) {
    const fields = await extractor.extract(text, { event: { message: { sender: { email: "sender@example.com" } } } });
    assert.equal(fields.pic, "other@example.com", text);
  }
});


test("an explicit person mention at offset zero wins over first-person ownership", async () => {
  const text = "@An tôi cần bạn làm báo cáo hôm nay";
  const fields = await createTaskExtractor({ provider: "rules", referenceDate: "2026-10-22" }).extract(text, {
    event: { message: { sender: { email: "sender@example.com" }, text: { content: text, mentioned_list: [{ username: "An", location: 0, length: 3, email: "an@example.com", employee_code: "AN" }] } } },
  });
  assert.equal(fields.pic, "an@example.com");
});

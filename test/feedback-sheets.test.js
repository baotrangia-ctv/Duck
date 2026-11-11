import test from "node:test";
import assert from "node:assert/strict";
import { FeedbackSheetsClient, buildFeedbackRow, feedbackDate } from "../src/feedback-sheets.js";

test("feedback row follows A:J, normalizes Name and has fixed defaults", () => {
  assert.deepEqual(buildFeedbackRow({ no: 4, name: " USER@Example.com ", createdAt: "11/07/2026", description: "Góp ý" }), [[4, "user@example.com", "OTHER", "11/07/2026", "Góp ý", "N/A", "IMPROVEMENT", "P2", "OPEN", ""]]);
  assert.equal(buildFeedbackRow({ name: "u@example.com", references: ["https://a.invalid", "https://b.invalid"] })[0][5], "https://a.invalid\nhttps://b.invalid");
  assert.throws(() => buildFeedbackRow({ name: "" }), /Thiếu email/);
  assert.equal(feedbackDate("2026-11-06T17:01:00Z"), "11/07/2026");
});

test("feedback queue allocates max(A)+1 and appends USER_ENTERED rows without headers", async () => {
  const calls = [];
  let max = 7;
  const client = new FeedbackSheetsClient({ spreadsheetId: "https://docs.google.com/spreadsheets/d/fake/edit", sheetName: "Feedback", now: () => Date.parse("2026-11-06T17:01:00Z"), tokenProvider: { isConfigured: () => true, getAccessToken: async () => "fake" }, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (options.method === "POST") {
      const row = JSON.parse(options.body).values[0];
      assert.equal(row[0], ++max);
      assert.equal(row[3], "11/07/2026");
      return { ok: true, json: async () => ({ updates: { updatedRange: `Feedback!A${max}:I${max}` } }) };
    }
    return { ok: true, json: async () => ({ values: [["No"], [max], ["n/a"], [2]] }) };
  } });
  const results = await Promise.all([client.appendFeedback({ name: "a@example.com" }), client.appendFeedback({ name: "b@example.com" })]);
  assert.deepEqual(results.map((r) => r.no), [8, 9]);
  assert.equal(calls.length, 4);
  assert.match(calls[0].url, /A2%3AJ/);
  assert.match(calls[1].url, /valueInputOption=USER_ENTERED/);
  await assert.rejects(client.appendFeedback({}), /Thiếu email/);
  assert.equal(calls.length, 4);
});

test("failed feedback append releases the queue and maps auth failures", async () => {
  const client = new FeedbackSheetsClient({ spreadsheetId: "fake", tokenProvider: { isConfigured: () => true, getAccessToken: async () => "fake" }, fetchImpl: async () => ({ ok: false, status: 403 }) });
  await assert.rejects(client.appendFeedback({ name: "a@example.com" }), /Editor/);
  assert.equal(client.isAuthorized(), false);
  client.fetchImpl = async (url, options) => ({ ok: true, json: async () => options.method === "POST" ? { updates: {} } : { values: [] } });
  assert.equal((await client.appendFeedback({ name: "a@example.com" })).no, 1);
});


test("feedback free text neutralizes all formula prefixes", () => {
  for (const prefix of ["=", "+", "-", "@", "\t", "\r", ""]) {
    const text = prefix + "sample";
    const safe = prefix ? "'" + text : text;
    const row = buildFeedbackRow({ no: 3, name: (["@", "\t", "\r", ""].includes(prefix) ? "u" : prefix) + "user@example.com", category: text, createdAt: "10/25/2026", description: text, references: [text, "https://b.invalid"], type: text })[0];
    assert.equal(row[1], ["=", "+", "-"].includes(prefix) ? "'" + prefix + "user@example.com" : "uuser@example.com");
    for (const index of [2, 4, 6]) assert.equal(row[index], safe);
    assert.equal(row[5], safe + "\nhttps://b.invalid");
    assert.equal(row[0], 3);
    assert.equal(row[3], "10/25/2026");
    assert.deepEqual(row.slice(7), ["P2", "OPEN", ""]);
  }
});


test("feedback 404 names its own spreadsheet variable", async () => {
  const client = new FeedbackSheetsClient({ spreadsheetId: "fake", spreadsheetLabel: "FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID", tokenProvider: { isConfigured: () => true, getAccessToken: async () => "fake" }, fetchImpl: async () => ({ ok: false, status: 404 }) });
  await assert.rejects(client.readValues("A:I"), /Kiểm tra FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID/);
});


test("one queued A2:J read numbers and annotates only new rows, including concurrent duplicates", async () => {
  const rows = [[12, "a@example.com", "OTHER", "", "'=Đăng nhập lỗi", "", "BUG"], [20, "", "", "", ""]];
  const calls = [];
  let tokens = 0;
  const client = new FeedbackSheetsClient({ spreadsheetId: "fake", tokenProvider: { isConfigured: () => true, getAccessToken: async () => { tokens++; return "fake"; } }, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (options.method === "POST") {
      const values = JSON.parse(options.body).values;
      assert.equal(values[0].length, 10);
      rows.push(values[0]);
      return { ok: true, json: async () => ({ updates: {} }) };
    }
    assert.ok(decodeURIComponent(url).endsWith("Sheet1!A2:J"));
    return { ok: true, json: async () => ({ values: structuredClone(rows) }) };
  } });
  await assert.rejects(client.appendFeedback({}), /Thiếu email/);
  assert.equal(tokens, 0);
  const results = await Promise.all([1, 2].map(() => client.appendFeedback({ name: "a@example.com", description: "=đăng nhập lỗi", type: "BUG" })));
  assert.deepEqual(results.map((r) => r.no), [21, 22]);
  assert.deepEqual(results.map((r) => r.duplicateOf), [[12], [21, 12]]);
  assert.equal(rows[2][9], "Có thể trùng với No 12");
  assert.equal(rows[3][9], "Có thể trùng với No 21, 12");
  assert.equal(rows[0].length, 7);
  await client.appendFeedback({ name: "a@example.com", description: "physics gravity" });
  assert.equal(rows.at(-1)[9], "");
  assert.equal(calls.filter((c) => !c.options.method).length, 3);
  assert.equal(calls.filter((c) => c.options.method === "POST").length, 3);
  assert.match(decodeURIComponent(calls[1].url), /Sheet1!A:J:append/);
  assert.equal(buildFeedbackRow({ name: "a@example.com", note: "=SUM(A1)" })[0][9], "'=SUM(A1)");
});

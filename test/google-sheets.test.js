import test from "node:test";
import assert from "node:assert/strict";
import { GoogleSheetsClient, buildTaskRow } from "../src/google-sheets.js";

function clientWithResponse(status, { now = () => 1_800_000_000_000, fetchImpl } = {}) {
  const tokenProvider = {
    isConfigured: () => true,
    getAccountEmail: () => "sheets-bot@example.com",
    getAccessToken: async () => "access-token",
  };
  return new GoogleSheetsClient({
    spreadsheetId: "sheet-id",
    tokenProvider,
    now,
    fetchImpl: fetchImpl || (async () => ({ ok: status < 400, status, json: async () => ({ spreadsheetId: "sheet-id" }) })),
  });
}

test("Sheets status identifies the service account and a readable sheet", async () => {
  const client = clientWithResponse(200);
  assert.deepEqual(client.getStatus(), {
    configured: true,
    authorized: true,
    accountEmail: "sheets-bot@example.com",
  });
  assert.equal(await client.checkSheetAccess(), true);
});

test("403 maps to a share instruction and marks the service account unauthorized", async () => {
  const client = clientWithResponse(403);
  await assert.rejects(client.readValues("Sheet1!A2:I"), /Chưa truy cập được Google Sheet\. Hãy share Sheet cho sheets-bot@example\.com với quyền Editor\./);
  assert.equal(client.isAuthorized(), false);
  assert.equal(await client.checkSheetAccess(), false);
});

test("404 maps to an actionable spreadsheet ID message", async () => {
  const client = clientWithResponse(404);
  await assert.rejects(client.readValues("Sheet1!A2:I"), /Không tìm thấy Google Sheet\. Kiểm tra TASKS_GOOGLE_SHEETS_SPREADSHEET_ID và quyền share\./);
});

test("sheet access results are cached for 60 seconds", async () => {
  let now = 1_800_000_000_000;
  let calls = 0;
  const client = clientWithResponse(200, {
    now: () => now,
    fetchImpl: async () => {
      calls += 1;
      return { ok: true, status: 200, json: async () => ({ spreadsheetId: "sheet-id" }) };
    },
  });
  assert.equal(await client.checkSheetAccess(), true);
  assert.equal(await client.checkSheetAccess(), true);
  assert.equal(calls, 1);
  now += 60_001;
  assert.equal(await client.checkSheetAccess(), true);
  assert.equal(calls, 2);
});

test("find, append, and update keep their Sheets API requests and A-I row shape", async () => {
  const requests = [];
  const existingRow = [7, "Original task", "pic@example.com", "09/30/2026", "P2", "TODO", "created", "updated", "creator@example.com"];
  const client = clientWithResponse(200, {
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), ...options });
      const method = options.method || "GET";
      if (method === "GET" && String(url).includes("?fields=sheets.properties")) {
        return { ok: true, json: async () => ({ sheets: [{ properties: { sheetId: 42, title: "Sheet1" } }] }) };
      }
      if (method === "GET" && String(url).includes("A2%3AI")) {
        return { ok: true, status: 200, json: async () => ({ values: [existingRow] }) };
      }
      if (method === "GET" && String(url).includes("A2%3AA")) {
        return { ok: true, status: 200, json: async () => ({ values: [[7]] }) };
      }
      if (method === "GET" && String(url).includes("A2%3AI2")) {
        return { ok: true, status: 200, json: async () => ({ values: [existingRow] }) };
      }
      if (method === "POST") {
        return { ok: true, status: 200, json: async () => ({ updates: { updatedRange: "Sheet1!A3:I3" } }) };
      }
      if (method === "PUT") {
        return { ok: true, status: 200, json: async () => ({ updatedRange: "Sheet1!A2:I2" }) };
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    },
  });

  assert.equal((await client.findTaskById(7)).rowNumber, 2);
  const appended = await client.appendTask({
    task: "New task", pic: "pic@example.com", deadline: "10/01/2026", priority: "P1",
    status: "TODO", createdAt: "new-created", creator: "creator@example.com",
  });
  assert.equal(appended.taskId, 8);
  assert.equal(appended.rowNumber, 3);
  const updated = await client.updateTask(2, {
    id: 7, task: "Updated task", pic: "pic@example.com", deadline: "10/02/2026",
    priority: "P0", status: "IN PROGRESS", createdAt: "created", updatedAt: "changed",
  });
  assert.equal(updated.updatedRange, "Sheet1!A2:I2");

  const get = requests.filter((request) => !request.method || request.method === "GET");
  assert.match(decodeURIComponent(get[0].url), /values\/Sheet1!A2:I$/);
  assert.equal(requests[1].method || "GET", "GET");
  const appendRequest = requests.find((request) => request.method === "POST");
  assert.match(decodeURIComponent(appendRequest.url), /values\/Sheet1!A:I:append\?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS/);
  const appendedRow = JSON.parse(appendRequest.body).values[0];
  assert.equal(appendedRow.length, 9);
  assert.equal(appendedRow[0], 8);
  assert.equal(appendedRow[8], "creator@example.com");
  const updateRequest = requests.find((request) => request.method === "PUT");
  assert.match(decodeURIComponent(updateRequest.url), /values\/Sheet1!A2:I2\?valueInputOption=USER_ENTERED/);
  const updatedRow = JSON.parse(updateRequest.body).values[0];
  assert.equal(updatedRow.length, 9);
  assert.equal(updatedRow[0], 7);
  assert.equal(updatedRow[8], "creator@example.com");
  assert.equal(appendedRow[3], 46296);
  assert.equal(updatedRow[3], 46297);
  const formats = requests.filter((request) => request.url.endsWith(":batchUpdate"));
  assert.equal(formats.length, 2);
  for (const [index, row] of [3, 2].entries()) {
    assert.deepEqual(JSON.parse(formats[index].body).requests, [{ repeatCell: {
      range: { sheetId: 42, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: 3, endColumnIndex: 4 },
      cell: { userEnteredFormat: { numberFormat: { type: "DATE", pattern: "MM/dd/yyyy" } } },
      fields: "userEnteredFormat.numberFormat",
    } }]);
  }
  assert.equal(requests.filter((request) => request.url.includes("?fields=sheets.properties")).length, 1);
  assert.ok(requests.every((request) => request.headers.Authorization === "Bearer access-token"));
});


test("task text neutralizes formula prefixes while preserving the row contract", () => {
  for (const prefix of ["=", "+", "-", "@", "\t", "\r", ""]) {
    const text = prefix + "sample";
    assert.deepEqual(buildTaskRow({ id: 1, task: text, pic: "a@example.com", deadline: "10/25/2026", priority: "P2" })[0],
      [1, prefix ? "'" + text : text, "a@example.com", 46320, "P2", "TODO", "", "", ""]);
  }
});

test("append formats the response tab and awaits formatting inside the write queue", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  let releaseFormat;
  let formatStarted;
  const started = new Promise((resolve) => { formatStarted = resolve; });
  const gate = new Promise((resolve) => { releaseFormat = resolve; });
  try {
    globalThis.fetch = async (url, options) => {
      requests.push({ url: String(url), ...options });
      let data = {};
      if (String(url).includes("?fields=sheets.properties")) {
        data = { sheets: [{ properties: { sheetId: 21, title: "Tasks O'Brien" } }] };
      } else if (String(url).endsWith(":batchUpdate")) {
        if (requests.filter((request) => request.url.endsWith(":batchUpdate")).length === 1) {
          formatStarted();
          await gate;
        }
      } else if (String(url).includes(":append?")) {
        data = { updates: { updatedRange: "'Tasks O''Brien'!A9:I9" } };
      } else if (options.method === "PUT") {
        data = { updatedRange: "'Tasks O''Brien'!A4:I4" };
      } else {
        data = { values: [[3]] };
      }
      return { ok: true, json: async () => data };
    };
    const client = clientWithResponse(200, { fetchImpl: (...args) => fetch(...args) });
    client.range = "'Tasks O''Brien'!A:I";
    const append = client.appendTask({ deadline: "11/20/2026" });
    const update = client.updateTask(4, { id: 3, creator: "owner@example.com", deadline: "46346" });
    await started;
    assert.equal(requests.some((request) => request.method === "PUT"), false);
    releaseFormat();
    await Promise.all([append, update]);
    const formats = requests.filter((request) => request.url.endsWith(":batchUpdate"));
    assert.deepEqual(formats.map((request) => JSON.parse(request.body).requests[0].repeatCell.range), [
      { sheetId: 21, startRowIndex: 8, endRowIndex: 9, startColumnIndex: 3, endColumnIndex: 4 },
      { sheetId: 21, startRowIndex: 3, endRowIndex: 4, startColumnIndex: 3, endColumnIndex: 4 },
    ]);
    assert.equal(requests.filter((request) => request.url.includes("?fields=sheets.properties")).length, 1);
    assert.equal(JSON.parse(requests.find((request) => request.method === "PUT").body).values[0][3], 46346);
  } finally {
    releaseFormat?.();
    globalThis.fetch = originalFetch;
  }
});

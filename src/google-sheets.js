import { literalSheetText } from "./sheet-text.js";
import { deadlineToSheetValue } from "./sheet-date.js";
import { SheetsClient, normalizeSpreadsheetId } from "./sheets-client.js";
import { findMatchingSheetTasks, sheetRowToTask } from "./sheet-task-updates.js";

const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";

function columnLetter(index) {
  let value = index + 1;
  let result = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

function buildTaskRow({ id, task, taskContent, pic, deadline, priority, status, createdAt, updatedAt, creator }) {
  return [[
    Number.isInteger(id) ? id : "",
    literalSheetText(task || taskContent || ""),
    pic || "",
    deadlineToSheetValue(deadline),
    priority || "",
    status || "TODO",
    createdAt || "",
    updatedAt || createdAt || "",
    String(creator || "").trim().toLowerCase(),
  ]];
}

class GoogleSheetsClient extends SheetsClient {
  async listTasks() {
    const token = await this.getAccessToken();
    const values = await this.readValues(`${this.sheetName}!A2:I`, token);
    return values.map((row, index) => sheetRowToTask(row, index + 2)).filter(Boolean);
  }

  async findTaskById(taskId) {
    const normalizedId = String(taskId ?? "").trim();
    if (!/^\d+$/.test(normalizedId)) return null;
    const token = await this.getAccessToken();
    const values = await this.readValues(`${this.sheetName}!A2:I`, token);
    for (let index = 0; index < values.length; index += 1) {
      const task = sheetRowToTask(values[index], index + 2);
      if (task && String(task.id) === normalizedId) return task;
    }
    return null;
  }

  async findTasksByText(query, maxResults = 10) {
    const token = await this.getAccessToken();
    const values = await this.readValues(`${this.sheetName}!A2:I`, token);
    return findMatchingSheetTasks(values, query, maxResults);
  }

  async nextTaskId(token) {
    return this.nextNumericId(token);
  }

  async appendTask(task) {
    return this.enqueue(() => this._appendTask(task));
  }

  async _appendTask(task) {
    if (!this.isConfigured()) throw new Error("Google Sheets chưa sẵn sàng. Kiểm tra service account và quyền share Sheet.");
    const token = await this.getAccessToken();
    const taskId = await this.nextTaskId(token);
    const result = await this.appendValues(buildTaskRow({ ...task, id: taskId }), token);
    await this.formatTaskDeadline(result.rowNumber, result.updatedRange, token);
    return { taskId, ...result };
  }

  async formatTaskDeadline(row, updatedRange, token) {
    if (!Number.isInteger(row) || row < 2) {
      throw new Error("Không xác định được dòng task để định dạng Deadline trong Google Sheet.");
    }
    const title = updatedRange.slice(0, updatedRange.lastIndexOf("!"));
    const sheetName = title.startsWith("'") && title.endsWith("'")
      ? title.slice(1, -1).replace(/''/g, "'") : title;
    const sheetId = await this.resolveSheetId(sheetName || this.sheetName, token);
    await this.request(`${SHEETS_API}/${encodeURIComponent(this.spreadsheetId)}:batchUpdate`, {
      token,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requests: [{ repeatCell: {
        range: { sheetId, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: 3, endColumnIndex: 4 },
        cell: { userEnteredFormat: { numberFormat: { type: "DATE", pattern: "MM/dd/yyyy" } } },
        fields: "userEnteredFormat.numberFormat",
      } }] }),
    });
  }

  async updateTask(rowNumber, task) {
    return this.enqueue(() => this._updateTask(rowNumber, task));
  }

  async updateTaskIfStatus(rowNumber, task, expectedStatus) {
    return this.enqueue(() => this._updateTaskIfStatus(rowNumber, task, expectedStatus));
  }

  async _updateTaskIfStatus(rowNumber, task, expectedStatus) {
    if (!this.isConfigured()) throw new Error("Google Sheets chưa sẵn sàng. Kiểm tra service account và quyền share Sheet.");
    if (!Number.isInteger(Number(rowNumber)) || Number(rowNumber) < 2) {
      throw new Error("Không xác định được dòng task cần update trong Google Sheet");
    }
    const token = await this.getAccessToken();
    const row = Number(rowNumber);
    const range = `${this.sheetName}!A${row}:I${row}`;
    const rows = await this.readValues(range, token);
    const currentTask = sheetRowToTask(rows[0], row);
    const taskId = task.id ?? task.taskId;
    if (!currentTask || String(currentTask.id) !== String(taskId)) {
      return { updated: false, notFound: true, task: currentTask, rowNumber: row };
    }
    const currentStatus = String(currentTask.status || "TODO").trim().toUpperCase().replace(/\s+/g, " ");
    const expected = String(expectedStatus || "").trim().toUpperCase().replace(/\s+/g, " ");
    const matchesExpected = currentStatus === expected || (expected === "TODO" && currentStatus === "TO DO");
    if (!matchesExpected) return { updated: false, task: currentTask, rowNumber: row };
    const result = await this._writeTaskRow(row, { ...currentTask, ...task }, token);
    return { ...result, updated: true, task: { ...currentTask, ...task } };
  }

  async _updateTask(rowNumber, task) {
    if (!this.isConfigured()) throw new Error("Google Sheets chưa sẵn sàng. Kiểm tra service account và quyền share Sheet.");
    if (!Number.isInteger(Number(rowNumber)) || Number(rowNumber) < 2) {
      throw new Error("Không xác định được dòng task cần update trong Google Sheet");
    }
    const token = await this.getAccessToken();
    return this._writeTaskRow(Number(rowNumber), task, token);
  }

  async _writeTaskRow(row, task, token) {
    const range = `${this.sheetName}!A${row}:I${row}`;
    let creator = task.creator;
    if (!String(creator || "").trim()) {
      const existingRows = await this.readValues(range, token);
      creator = existingRows[0]?.[8] ?? "";
    }
    const endpoint = `${SHEETS_API}/${encodeURIComponent(this.spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`;
    const response = await this.request(endpoint, {
      token,
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        majorDimension: "ROWS",
        values: buildTaskRow({ ...task, creator, id: task.id ?? task.taskId }),
      }),
    });
    const data = await response.json();
    await this.formatTaskDeadline(row, data.updatedRange || range, token);
    return { taskId: task.id ?? task.taskId ?? null, updatedRange: data.updatedRange || range, rowNumber: row };
  }
}

export { GoogleSheetsClient, buildTaskRow, columnLetter, normalizeSpreadsheetId };

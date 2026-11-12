const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";

function normalizeSpreadsheetId(value) {
  const raw = String(value || "").trim();
  const match = raw.match(/\/spreadsheets\/d\/([^/]+)/i);
  return match ? match[1] : raw;
}

class SheetsClient {
  constructor({
    spreadsheetId = "",
    spreadsheetLabel = "TASKS_GOOGLE_SHEETS_SPREADSHEET_ID",
    sheetName = "Sheet1",
    range = "A:I",
    tokenProvider = null,
    fetchImpl = (...args) => fetch(...args),
    now = Date.now,
  } = {}) {
    this.spreadsheetLabel = spreadsheetLabel;
    this.spreadsheetId = normalizeSpreadsheetId(spreadsheetId);
    this.sheetName = sheetName;
    this.range = range;
    this.tokenProvider = tokenProvider;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.authorized = this.isConfigured();
    this.sheetAccessCache = null;
    this.sheetIds = new Map();
    this.appendQueue = Promise.resolve();
  }

  isConfigured() {
    return Boolean(this.spreadsheetId && this.tokenProvider?.isConfigured?.());
  }

  isAuthorized() {
    return this.isConfigured() && this.authorized;
  }

  getStatus() {
    return {
      configured: this.isConfigured(),
      authorized: this.isAuthorized(),
      accountEmail: this.tokenProvider?.getAccountEmail?.() || "",
    };
  }

  targetRange() {
    return this.range.includes("!") ? this.range : `${this.sheetName}!${this.range}`;
  }

  async getAccessToken() {
    if (!this.isConfigured()) throw new Error("Google Sheets chưa sẵn sàng. Kiểm tra service account và quyền share Sheet.");
    try {
      const token = await this.tokenProvider.getAccessToken();
      this.authorized = true;
      return token;
    } catch {
      this.authorized = false;
      throw new Error("Google Sheets chưa sẵn sàng. Kiểm tra service account và quyền share Sheet.");
    }
  }

  errorForStatus(status) {
    if (status === 403) {
      const email = this.tokenProvider?.getAccountEmail?.() || "service account";
      return new Error(`Chưa truy cập được Google Sheet. Hãy share Sheet cho ${email} với quyền Editor.`);
    }
    if (status === 404) {
      return new Error(`Không tìm thấy Google Sheet. Kiểm tra ${this.spreadsheetLabel} và quyền share.`);
    }
    return new Error(`Google Sheets HTTP ${status}`);
  }

  async request(endpoint, options = {}) {
    const token = options.token || await this.getAccessToken();
    const { token: unusedToken, ...requestOptions } = options;
    const response = await this.fetchImpl(endpoint, {
      ...requestOptions,
      headers: { ...(requestOptions.headers || {}), Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) this.authorized = false;
      throw this.errorForStatus(response.status);
    }
    this.authorized = true;
    return response;
  }

  async checkSheetAccess() {
    if (!this.isConfigured()) return null;
    if (this.sheetAccessCache && this.now() - this.sheetAccessCache.checkedAt < 60_000) {
      return this.sheetAccessCache.value;
    }
    const endpoint = `${SHEETS_API}/${encodeURIComponent(this.spreadsheetId)}?fields=spreadsheetId`;
    let value = false;
    try {
      await this.request(endpoint);
      value = true;
    } catch {
      value = false;
    }
    this.sheetAccessCache = { value, checkedAt: this.now() };
    return value;
  }

  async readValues(range, token) {
    const endpoint = `${SHEETS_API}/${encodeURIComponent(this.spreadsheetId)}/values/${encodeURIComponent(range)}`;
    const response = await this.request(endpoint, token ? { token } : {});
    const data = await response.json();
    return Array.isArray(data.values) ? data.values : [];
  }

  async resolveSheetId(sheetName, token) {
    if (!this.sheetIds.has(sheetName)) {
      const endpoint = `${SHEETS_API}/${encodeURIComponent(this.spreadsheetId)}?fields=sheets.properties(sheetId,title)`;
      const response = await this.request(endpoint, { token });
      const data = await response.json();
      for (const { properties } of data.sheets || []) {
        if (Number.isInteger(properties?.sheetId)) this.sheetIds.set(properties.title, properties.sheetId);
      }
    }
    if (!this.sheetIds.has(sheetName)) throw new Error("Không tìm thấy tab Google Sheet để định dạng Deadline.");
    return this.sheetIds.get(sheetName);
  }

  enqueue(operation) {
    const pending = this.appendQueue.then(operation);
    this.appendQueue = pending.catch(() => {});
    return pending;
  }

  async nextNumericId(token) {
    const values = await this.readValues(`${this.sheetName}!A2:A`, token);
    let maxId = 0;
    for (const row of values) {
      const value = String(row?.[0] ?? "").trim();
      if (/^\d+$/.test(value)) maxId = Math.max(maxId, Number(value));
    }
    return maxId + 1;
  }

  async appendValues(values, token) {
    const endpoint = `${SHEETS_API}/${encodeURIComponent(this.spreadsheetId)}/values/${encodeURIComponent(this.targetRange())}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
    const response = await this.request(endpoint, {
      token, method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values }),
    });
    const data = await response.json();
    const updatedRange = data.updates?.updatedRange || "";
    const rowMatch = updatedRange.match(/!(?:[A-Z]+)(\d+)/i);
    return { updatedRange, rowNumber: rowMatch ? Number(rowMatch[1]) : null };
  }
}

export { SheetsClient, normalizeSpreadsheetId };

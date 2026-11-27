import { SheetsClient } from "./sheets-client.js";
import { normalizeRepoName, repoKey } from "./github-webhook.js";

const API = "https://sheets.googleapis.com/v4/spreadsheets";

function encodeHeads(state = { initialized: false, prs: {} }) {
  const prs = { ...state.prs };
  let truncated = Boolean(state.truncated);
  const encode = () => JSON.stringify({ initialized: Boolean(state.initialized), prs, ...(truncated ? { truncated: true } : {}) });
  let json = encode();
  for (const number of Object.keys(prs).sort((a, b) => Number(a) - Number(b))) {
    if (json.length < 40000) break;
    delete prs[number];
    truncated = true;
    json = encode();
  }
  return json;
}

function decodeHeads(raw) {
  const state = raw ? JSON.parse(raw) : { initialized: false, prs: {} };
  if (!state || typeof state.initialized !== "boolean" || !state.prs || typeof state.prs !== "object" || Array.isArray(state.prs)
    || Object.entries(state.prs).some(([number, head]) => !/^[1-9]\d*$/.test(number) || !/^[a-f0-9]{7,64}$/i.test(head))) {
    throw new Error("Trạng thái PR không hợp lệ.");
  }
  return state;
}

class GithubSheetsClient extends SheetsClient {
  constructor(options = {}) {
    super({ spreadsheetLabel: "GITHUB_REPOS_SPREADSHEET_ID", sheetName: "GitHubRepos", range: "A:E", ...options });
  }

  tab() { return `'${this.sheetName.replaceAll("'", "''")}'`; }

  async readRegistry() {
    const rows = await this.readValues(`${this.tab()}!A2:E`);
    const seen = new Set(), entries = [], invalidRows = [];
    for (const [index, row] of rows.entries()) {
      if (row.every((cell) => String(cell ?? "").trim() === "")) continue;
      try {
        const repo = normalizeRepoName(row[0]);
        if (!repo || seen.has(repoKey(repo))) throw new Error();
        const state = decodeHeads(row[3]);
        seen.add(repoKey(repo));
        entries.push({ repo, addedBy: String(row[1] || ""), addedAt: String(row[2] || ""),
          state, lastPollAt: String(row[4] || ""), rowNumber: index + 2 });
      } catch { invalidRows.push(index + 2); }
    }
    return { entries, invalidRows };
  }

  async writeRange(range, values) {
    await this.request(`${API}/${encodeURIComponent(this.spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values }),
    });
  }

  async appendRepo(entry) {
    const response = await this.request(`${API}/${encodeURIComponent(this.spreadsheetId)}/values/${encodeURIComponent(`${this.tab()}!A:E`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: [this.row(entry)] }),
    });
    const data = await response.json();
    return Number(data.updates?.updatedRange?.match(/![A-Z]+(\d+)/)?.[1]) || null;
  }

  row(entry) { return [entry.repo, entry.addedBy, entry.addedAt, encodeHeads(entry.state), entry.lastPollAt || ""]; }

  async rewriteRepos(entries) {
    if (entries.length) await this.writeRange(`${this.tab()}!A2:E${entries.length + 1}`, entries.map((entry) => this.row(entry)));
    await this.request(`${API}/${encodeURIComponent(this.spreadsheetId)}/values/${encodeURIComponent(`${this.tab()}!A${entries.length + 2}:E`)}:clear`, { method: "POST" });
  }

  async writeHeads(entry, json) {
    await this.writeRange(`${this.tab()}!D${entry.rowNumber}:E${entry.rowNumber}`, [[json, entry.lastPollAt || ""]]);
  }
}

// All mutations share the SheetsClient queue so row rewrites cannot race head updates.
function createGithubSheetRegistry({ sheets, seeds = "", now = () => new Date() }) {
  let entries = [];
  let loaded = false;
  let loadError = "";
  let rewritePending = false;
  let invalidRows = [];
  const seedRepos = String(seeds).split(",").map(normalizeRepoName).filter(Boolean);
  const seedKeys = new Set(seedRepos.map(repoKey));
  const saved = new Map();
  const writeErrors = new Map();
  const safeError = "Không truy cập được Google Sheet GitHubRepos. Kiểm tra tab, service account và quyền Editor.";

  function list() {
    const result = new Map(entries.map((entry) => [repoKey(entry.repo), { repo: entry.repo, addedBy: entry.addedBy, addedAt: entry.addedAt }]));
    for (const repo of seedRepos) result.set(repoKey(repo), { ...(result.get(repoKey(repo)) || { repo, addedBy: "", addedAt: "" }), fromConfig: true });
    return [...result.values()].sort((a, b) => a.repo.localeCompare(b.repo));
  }

  function registryWarning() {
    return invalidRows.length ? `Dòng Google Sheet GitHubRepos không hợp lệ hoặc trùng lặp: ${invalidRows.join(", ")}. Sửa các dòng này trước khi thêm/gỡ repo.` : "";
  }

  async function ensureLoaded() {
    if (loaded && !invalidRows.length) return true;
    return sheets.enqueue(async () => {
      if (loaded && !invalidRows.length) return true;
      try {
        const snapshot = await sheets.readRegistry();
        const previous = new Map(entries.map((entry) => [repoKey(entry.repo), entry]));
        entries = snapshot.entries;
        invalidRows = snapshot.invalidRows;
        for (const entry of entries) {
          saved.set(repoKey(entry.repo), encodeHeads(entry.state));
          const dirty = previous.get(repoKey(entry.repo));
          if (dirty && writeErrors.has(repoKey(entry.repo))) { entry.state = dirty.state; entry.lastPollAt = dirty.lastPollAt; }
        }
        loaded = true;
        loadError = "";
        return true;
      } catch { loaded = false; loadError = safeError; return false; }
    });
  }

  async function flushRewrite() {
    if (!rewritePending) return;
    await sheets.rewriteRepos(entries);
    entries.forEach((entry, index) => { entry.rowNumber = index + 2; saved.set(repoKey(entry.repo), encodeHeads(entry.state)); });
    rewritePending = false;
    loadError = "";
  }

  async function change(value, options, remove) {
    if (!await ensureLoaded()) return { ok: false, status: 503, error: loadError, sheetWriteSucceeded: false };
    return sheets.enqueue(async () => {
      if (invalidRows.length) return { ok: false, status: 409, error: registryWarning(), sheetWriteSucceeded: false };
      const repo = normalizeRepoName(value);
      const key = repoKey(repo);
      const entry = entries.find((item) => repoKey(item.repo) === key);
      if (!repo) return { ok: false, status: 400, error: "Repo phải có dạng owner/name." };
      if (remove && seedKeys.has(key)) return { ok: false, status: 400, error: "Repo từ cấu hình GITHUB_WATCH_REPOS không thể gỡ trên dashboard." };
      if (remove && !entry) return { ok: false, status: 404, error: "Repo chưa được đăng ký." };
      if (!remove && list().some((item) => repoKey(item.repo) === key)) return { ok: false, status: 409, error: "Repo đã được đăng ký." };
      if (!remove && list().length >= 200) return { ok: false, status: 400, error: "Chỉ hỗ trợ tối đa 200 repo." };
      const added = { repo, addedBy: String(options?.addedBy || ""), addedAt: now().toISOString(), state: { initialized: false, prs: {} }, lastPollAt: "" };
      try {
        await flushRewrite();
        if (remove) {
          // Retain the desired full block until both the write and tail clear succeed.
          entries = entries.filter((item) => item !== entry);
          rewritePending = true;
          await flushRewrite();
          saved.delete(key);
        } else {
          added.rowNumber = await sheets.appendRepo(added);
          if (!added.rowNumber) throw new Error("Thiếu vị trí dòng đã lưu.");
          entries.push(added);
          saved.set(key, encodeHeads(added.state));
        }
        loadError = "";
        return { ok: true, repo: remove ? entry : { repo, addedBy: added.addedBy, addedAt: added.addedAt }, sheetWriteSucceeded: true };
      } catch {
        loadError = remove ? "Không lưu được danh sách repo vào Google Sheet; sẽ thử lại." : "Không đăng ký được repo vào Google Sheet. Vui lòng thử lại.";
        return { ok: false, status: 502, error: loadError, sheetWriteSucceeded: false };
      }
    });
  }

  return {
    storage: `Google Sheet · tab ${sheets.sheetName}`,
    ensureLoaded, list, has: (repo) => list().some((item) => repoKey(item.repo) === repoKey(repo)),
    get loadError() { return loadError; },
    get warning() { return registryWarning(); },
    getStates() { return Object.fromEntries(entries.map((entry) => [repoKey(entry.repo), { ...entry.state, lastPollAt: entry.lastPollAt }])); },
    add: (repo, options) => change(repo, options, false), remove: (repo) => change(repo, {}, true),
    stateError: (repo) => writeErrors.get(repoKey(repo)) || "",
    async saveStates(states) {
      if (!loaded) return;
      await sheets.enqueue(async () => {
        for (const entry of entries) {
          const state = states[repoKey(entry.repo)];
          if (state) { entry.state = state; entry.lastPollAt = state.lastPollAt || ""; }
        }
        try { await flushRewrite(); } catch { loadError = safeError; return; }
        for (const entry of entries) {
          const key = repoKey(entry.repo), json = encodeHeads(entry.state);
          if (JSON.parse(json).truncated) entry.state.truncated = true;
          if (json === saved.get(key)) continue;
          try {
            await sheets.writeHeads(entry, json);
            saved.set(key, json);
            writeErrors.delete(key);
          } catch { writeErrors.set(key, "Không lưu được trạng thái PR vào Google Sheet; sẽ thử lại."); }
        }
      });
    },
  };
}

export { GithubSheetsClient, createGithubSheetRegistry, encodeHeads };

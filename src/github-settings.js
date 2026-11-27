import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

function validGroupId(value) {
  return typeof value === "string" && (value.trim() === "" || /^[A-Za-z0-9_-]{1,128}$/.test(value.trim()));
}

// Settings share the registry client's transport and mutation queue, but never its A:E tab.
function createGithubSettings({ sheets, sheetName = "GitHubSettings", path, envGroupId = "", now = () => new Date() } = {}) {
  const useSheet = Boolean(sheets?.spreadsheetId);
  const tab = `'${sheetName.replaceAll("'", "''")}'`;
  const storage = useSheet ? "Website (Google Sheet)" : "Website (file local)";
  const readError = "Không đọc được cấu hình Group ID. Kiểm tra tab GitHubSettings, quyền Editor hoặc file local; chưa thể lưu thay đổi.";
  let groupId = "", rowNumber = 2, loaded = false, error = "";
  let queue = Promise.resolve();
  const enqueue = (operation) => {
    if (useSheet) return sheets.enqueue(operation);
    const result = queue.then(operation);
    queue = result.catch(() => {});
    return result;
  };

  function getGroupId() { return groupId || String(envGroupId).trim(); }
  function status({ owner = false } = {}) {
    const effective = getGroupId();
    return { groupConfigured: Boolean(effective), groupSource: groupId ? storage : effective ? "Biến môi trường" : "",
      groupId: owner ? effective : effective ? "Đã cấu hình" : "", settingsError: error };
  }

  async function ensureLoaded() {
    if (loaded) return true;
    return enqueue(async () => {
      if (loaded) return true;
      try {
        let value = "";
        if (useSheet) {
          const rows = await sheets.readValues(`${tab}!A2:D`);
          const matches = rows.map((row, index) => ({ row, number: index + 2 })).filter(({ row }) => row[0] === "alert_group_id");
          if (matches.length > 1) throw new Error();
          rowNumber = matches[0]?.number || rows.length + 2;
          value = matches[0]?.row[1] ?? "";
        } else if (path && existsSync(path)) {
          value = JSON.parse(readFileSync(path, "utf8")).groupId;
        }
        if (!validGroupId(value)) throw new Error();
        groupId = value.trim();
        loaded = true;
        error = "";
        return true;
      } catch {
        error = readError;
        return false;
      }
    });
  }

  async function save(value, { updatedBy = "" } = {}) {
    if (!validGroupId(value)) return { ok: false, status: 400, error: "Group ID chỉ gồm 1–128 ký tự A–Z, a–z, 0–9, _ hoặc -; để trống để dùng biến môi trường." };
    if (!await ensureLoaded()) return { ok: false, status: 503, error };
    return enqueue(async () => {
      const next = value.trim();
      const updatedAt = now().toISOString();
      try {
        if (useSheet) {
          await sheets.writeRange(`${tab}!A${rowNumber}:D${rowNumber}`, [["alert_group_id", next, String(updatedBy), updatedAt]]);
        } else if (path) {
          mkdirSync(dirname(path), { recursive: true });
          const temp = `${path}.${process.pid}.tmp`;
          writeFileSync(temp, JSON.stringify({ groupId: next, updatedBy: String(updatedBy), updatedAt }) + "\n", "utf8");
          renameSync(temp, path);
        }
        groupId = next;
        error = "";
        return { ok: true, ...status({ owner: true }) };
      } catch {
        error = "Không lưu được cấu hình Group ID. Vui lòng thử lại.";
        return { ok: false, status: 502, error };
      }
    });
  }

  return { ensureLoaded, getGroupId, status, save };
}

export { createGithubSettings, validGroupId };

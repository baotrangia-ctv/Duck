import { randomBytes } from "node:crypto";
import { classifyNoPicIntent, hasAssignmentPic, selectTasks, formatTaskList, taskSheetLink } from "./message-intent.js";
import { isTaskMessageUpdateAuthorized } from "./confirmation-auth.js";
import { buildTaskIntentMenu } from "./seatalk.js";
import { stripLeadingMentions } from "./message-mentions.js";

const MENU_TTL_MS = 15 * 60 * 1000;
const MAX_MENUS = 500;

function createNoPicFlow({ seatalk, googleSheets, updateProcessing, now = Date.now }) {
  const menus = new Map();
  function prune() {
    for (const [id, menu] of menus) if (menu.expiresAt <= now()) menus.delete(id);
    while (menus.size >= MAX_MENUS) menus.delete(menus.keys().next().value);
  }
  async function reply(record, content) {
    await seatalk.sendReply(record.parsed, { tag: "text", text: { format: 2, content } });
  }
  async function respond(record, classification) {
    if (classification.intent === "get_sheet_link") {
      await reply(record, taskSheetLink(googleSheets.spreadsheetId) || "Chưa cấu hình Google Sheet Tasks hiện tại.");
      return;
    }
    if (classification.intent === "list_tasks") {
      if (Object.values(classification.filters || {}).includes("__missing_sender__")) {
        await reply(record, "Không xác định được email của bạn để lọc task. Vui lòng kiểm tra thông tin tài khoản SeaTalk rồi thử lại.");
        return;
      }
      if (!googleSheets.isConfigured() || !googleSheets.isAuthorized()) {
        await reply(record, "Google Sheets chưa sẵn sàng. Kiểm tra cấu hình service account và quyền share Sheet.");
        updateProcessing(record, { sheet: { status: googleSheets.isConfigured() ? "auth_required" : "not_configured" } });
        return;
      }
      const tasks = selectTasks(await googleSheets.listTasks(), classification.filters);
      await reply(record, formatTaskList(tasks, classification.filters || {}, googleSheets.spreadsheetId));
      return;
    }
    prune();
    const id = randomBytes(16).toString("hex");
    menus.set(id, {
      creatorEmail: record.parsed.email,
      creatorEmployeeCode: record.parsed.employeeCode,
      creatorSeatalkId: record.parsed.seatalkId || record.parsed.senderId,
      target: { ...record.parsed }, expiresAt: now() + MENU_TTL_MS,
    });
    try {
      await seatalk.sendReply(record.parsed, buildTaskIntentMenu(id));
    } catch (error) {
      menus.delete(id);
      throw error;
    }
  }
  async function safely(record, action) {
    try {
      await action();
      updateProcessing(record, { confirmation: { status: "intent_replied", error: "" } });
    } catch (error) {
      updateProcessing(record, { confirmation: { status: "failed", error: error.message } });
      try { await reply(record, "Chưa thể xử lý yêu cầu task. Vui lòng thử lại hoặc kiểm tra quyền Google Sheet."); } catch { /* Preserve the first delivery/read error. */ }
    }
  }
  async function processMessage(record, { skipSheet = false } = {}) {
    prune();
    const options = { payload: record.payload, senderEmail: record.parsed.email };
    let classification = classifyNoPicIntent(record.parsed.text, options);
    const pending = [...menus.values()].reverse().find((menu) => menu.awaitingFilters
      && menu.target.groupId === record.parsed.groupId && isTaskMessageUpdateAuthorized(record, menu));
    const body = stripLeadingMentions(record.parsed.text, record.payload).normalize("NFC");
    const startsWithFilter = /^(?:p[012]|todo|to do|in progress|done|not do|status|priority|pic|creator|người tạo|nguoi tao|của|cua|quá hạn|qua han|hôm nay|hom nay|tuần này|tuan nay|tháng|thang)(?![\p{L}\p{N}])/iu.test(body);
    if (classification.intent === "unknown" && pending && startsWithFilter) {
      // Append the list marker so verified mention offsets remain valid.
      const candidate = classifyNoPicIntent(`${record.parsed.text} list task`, options);
      if (candidate.intent === "list_tasks" && Object.keys(candidate.filters).length) classification = candidate;
    }
    if (classification.intent !== "list_tasks" && hasAssignmentPic(record.parsed.text, record.payload)) return false;
    if (pending && classification.intent === "list_tasks" && !skipSheet) pending.awaitingFilters = false;
    updateProcessing(record, {
      extraction: { status: "intent", intent: classification.intent },
      sheet: { status: "not_attempted", error: "" },
    });
    if (skipSheet) {
      updateProcessing(record, { confirmation: { status: "skipped" } });
      return true;
    }
    await safely(record, () => respond(record, classification));
    return true;
  }
  async function handleClick(action, record) {
    prune();
    const menu = menus.get(action.menuId);
    if (!menu || !isTaskMessageUpdateAuthorized(record, menu)) {
      updateProcessing(record, { confirmation: { status: "ignored", error: "" } });
      return;
    }
    // Reply to the source conversation; click payloads often omit the group/thread target.
    const targetRecord = { ...record, parsed: { ...menu.target, ...record.parsed, groupId: menu.target.groupId, threadId: menu.target.threadId, employeeCode: menu.target.employeeCode } };
    await safely(record, async () => {
      if (action.choice === "link") await respond(targetRecord, { intent: "get_sheet_link" });
      if (action.choice === "list") {
        await reply(targetRecord, "Bạn muốn xem task theo điều kiện nào? Hãy @bot và nêu PIC, người tạo, status, deadline hoặc priority. Ví dụ: @bot P0 chưa xong.");
        menu.awaitingFilters = true;
      }
      if (action.choice === "assign") await reply(targetRecord, "Để giao task, hãy nhắn: @bot @PIC nội dung task, deadline, priority. Ví dụ: @bot @An làm báo cáo, deadline: ngày mai, priority: P1.");
    });
  }
  return { processMessage, handleClick };
}

export { createNoPicFlow, MENU_TTL_MS, MAX_MENUS };

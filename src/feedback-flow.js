import { randomUUID } from "node:crypto";
import { buildFeedbackCard } from "./feedback-card.js";
import { parseFeedbackButtonValue } from "./feedback-routing.js";
import { isTaskMessageUpdateAuthorized } from "./confirmation-auth.js";
import { feedbackDate } from "./feedback-sheets.js";

function shouldProcessFeedback(record) {
  return record?.parsed?.kind === "message" && [
    "new_mentioned_message_received_from_group_chat", "message_from_bot_subscriber", "new_bot_subscriber_message",
  ].includes(record.parsed.eventType);
}

const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const WRITTEN_RETENTION_MS = 10 * 60 * 1000;

function createFeedbackFlow(context, { updateProcessing, drafts = new Map(), now = Date.now }) {
  function prune() {
    const time = Number(now());
    for (const [id, draft] of drafts) {
      const written = draft.writtenAt != null;
      const expiresAt = written ? draft.writtenAt + WRITTEN_RETENTION_MS : draft.retainedAt + DRAFT_TTL_MS;
      if (!draft.pendingClicks && draft.state !== "writing" && time >= expiresAt) {
        drafts.delete(id);
        delete draft.record;
      }
    }
  }
  const target = (record) => ({ groupId: record.parsed.groupId, threadId: record.parsed.threadId, employeeCode: record.parsed.employeeCode });
  async function reply(record, text) {
    if (!context.seatalk.isConfigured()) return;
    try { await context.seatalk.sendReply(target(record), { tag: "text", text: { content: text } }); }
    catch { /* Preserve the primary processing result if the explanatory reply fails. */ }
  }
  async function redraw(draft, completed = false) {
    const card = buildFeedbackCard(draft, { completed });
    if (draft.messageId) await context.seatalk.updateInteractiveMessage(draft.messageId, card);
    else {
      const result = await context.seatalk.sendReply(target(draft.record), card);
      draft.messageId = result?.message_id || result?.data?.message_id || null;
    }
    updateProcessing(draft.record, { confirmation: { status: completed ? "confirmed" : "sent", messageId: draft.messageId, error: "" } });
  }
  async function processMessage(record, { skipSheet = false } = {}) {
    prune();
    if (!shouldProcessFeedback(record)) return;
    updateProcessing(record, { extraction: { status: "processing" } });
    try {
      const fields = await context.extractor.extract(record.parsed.text, record.payload);
      if (!fields.description) {
        updateProcessing(record, { extraction: { status: "empty" }, confirmation: { status: "skipped" }, sheet: { status: "skipped" } });
        if (!skipSheet) await reply(record, "Vui lòng nhập nội dung góp ý cần ghi nhận.");
        return;
      }
      const draft = {
        ...fields, draftId: randomUUID(), record, createdAt: record.receivedAt,
        name: String(record.parsed.email || "").trim().toLowerCase(),
        creatorEmail: record.parsed.email, creatorEmployeeCode: record.parsed.employeeCode,
        creatorSeatalkId: record.parsed.seatalkId || record.parsed.senderId,
        state: "draft", retainedAt: Number(now()), pendingClicks: 0, queue: Promise.resolve(),
      };
      updateProcessing(record, { extraction: { status: "extracted", ...fields, name: draft.name, createdAt: feedbackDate(draft.createdAt), priority: "P2", taskStatus: "OPEN" }, confirmation: { draftId: draft.draftId }, sheet: { status: skipSheet ? "skipped" : "awaiting_confirmation" } });
      if (skipSheet) {
        updateProcessing(record, { confirmation: { status: "skipped" } });
        return;
      }
      drafts.set(draft.draftId, draft);
      if (!context.seatalk.isConfigured()) {
        updateProcessing(record, { confirmation: { status: "not_configured" } });
        return;
      }
      await redraw(draft);
    } catch (error) {
      updateProcessing(record, { confirmation: { status: "failed", error: error.message } });
    }
  }
  async function applyClick(action, draft, clickRecord) {
    if (draft.state === "written") {
      try { await redraw(draft, true); } catch (error) {
        updateProcessing(draft.record, { confirmation: { status: "failed", error: error.message } });
      }
      return;
    }
    if (action.kind === "confirmed") return;
    if (action.kind === "type") {
      draft.type = action.type;
      updateProcessing(draft.record, { extraction: { type: draft.type } });
      await redraw(draft);
      return;
    }
    let status, error;
    if (!draft.name || !/^[^\s@]+@[^\s@]+$/.test(draft.name)) {
      status = "failed"; error = "Thiếu email người gửi. Vui lòng gửi lại góp ý bằng tài khoản SeaTalk có email.";
    } else if (!context.writeEnabled) {
      status = "paused"; error = "Chức năng ghi góp ý đang tạm dừng.";
    } else if (!context.sheets.isConfigured()) {
      status = "not_configured"; error = "Chưa cấu hình Google Sheet cho góp ý.";
    } else if (!context.sheets.isAuthorized()) {
      status = "auth_required"; error = "Google Sheet góp ý chưa được cấp quyền truy cập.";
    }
    if (status) {
      updateProcessing(draft.record, { sheet: { status, error } });
      await reply(clickRecord, error);
      return;
    }
    draft.state = "writing";
    updateProcessing(draft.record, { sheet: { status: "writing", error: "" } });
    try {
      const result = await context.sheets.appendFeedback(draft);
      draft.no = result.no;
      draft.duplicateOf = result.duplicateOf || [];
      draft.state = "written";
      draft.writtenAt = Number(now());
      updateProcessing(draft.record, { extraction: { no: result.no }, sheet: { status: "written", ...result, error: "" } });
    } catch (error) {
      draft.state = "draft";
      updateProcessing(draft.record, { sheet: { status: "failed", error: error.message } });
      await reply(clickRecord, "Không ghi được góp ý. Vui lòng kiểm tra cấu hình rồi thử lại.");
      return;
    }
    // Mark written before updating the card so a redraw failure cannot append a second row.
    await redraw(draft, true);
  }
  async function handleClick(record) {
    prune();
    const action = parseFeedbackButtonValue(record.parsed.buttonValue);
    if (!action) return;
    const draft = drafts.get(action.draftId);
    if (!draft) { await reply(record, "Góp ý chưa xác nhận không còn tồn tại. Vui lòng gửi lại nội dung."); return; }
    if (!isTaskMessageUpdateAuthorized(record, draft)) {
      await reply(record, "Chỉ người gửi góp ý ban đầu mới được chọn loại hoặc xác nhận.");
      return;
    }
    draft.pendingClicks += 1;
    const operation = draft.queue.then(() => applyClick(action, draft, record)).catch((error) => {
      updateProcessing(draft.record, { confirmation: { status: "failed", error: error.message } });
    }).finally(() => { draft.pendingClicks -= 1; });
    draft.queue = operation;
    return operation;
  }
  return { processMessage, handleClick, drafts };
}

export { createFeedbackFlow, shouldProcessFeedback };

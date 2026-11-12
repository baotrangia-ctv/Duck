import { extractLabeledFields, extractPayloadHints, getReferenceDate, normalizeDeadline, normalizeStatus } from "./task-extractor.js";
import { stripLeadingMentions, verifiedMentions } from "./message-mentions.js";
import { detectTaskIntent, extractRequestedStatus } from "./sheet-task-updates.js";

const TASK_LIST_LIMIT = 15;
const boundary = (pattern) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, "iu");
const has = (text, pattern) => boundary(pattern).test(text);

function isSelfReference(text) {
  const value = String(text || "").normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/g, "d");
  // Query nouns and requests for help/viewing are not promises to do work.
  if (/^\s*(?:(?:cac|nhung|list|liet ke|danh sach|loc|xem)\s+)?(?:tasks?|cong viec)(?![\p{L}\p{N}])/iu.test(value)) return false;
  const match = value.match(boundary("(?:(?:toi|minh|em)\\s+(?:can|phai|se|muon|dang|du dinh|dinh|tu)|de\\s+(?:toi|minh|em))\\s+(\\p{L}+)"));
  if (match) return !has(match[1], "^(?:giup|ho|tro|xem|loc|liet|link|sheet|ban|anh|chi|ai|o|la|co|duoc|mot|cai|gi)$");
  return has(value, "(?:toi|minh|em)\\s+(?:lam|lo|nhan)\\s+\\p{L}+");
}

function classifyNoPicIntent(text, { payload, senderEmail, referenceDate = getReferenceDate() } = {}) {
  const value = String(text || "").normalize("NFC");
  const body = stripLeadingMentions(value, payload);
  if (/^(?:assign|giao|tạo|tao|log|ghi)\s+(?:task|việc|viec)(?![\p{L}\p{N}])/iu.test(body)) return { intent: "unknown" };
  if (has(value, "link|đường dẫn|duong dan") && has(value, "tasks?|sheet")) return { intent: "get_sheet_link" };
  if (has(value, "task\\s+sheet") && has(value, "ở đâu|o dau")) return { intent: "get_sheet_link" };
  if (isSelfReference(body)) return { intent: "unknown" };
  const mentions = verifiedMentions(payload?.event?.message?.text?.content ?? payload?.event?.message?.text?.plain_text ?? text, payload);
  const selfCreator = has(value, "(?:tôi|toi|mình|minh)\\s+(?:(?:đã|da)\\s+)?(?:giao|tạo|tao|assign)");
  const selfPic = has(value, "(?:giao\\s+cho\\s+(?:tôi|toi|mình|minh)|(?:tôi|toi|mình|minh)\\s+(?:đang làm|dang lam|phải làm|phai lam))");
  const givingMention = mentions.find((mention) => (mention.email || mention.user_email || mention.email_address)
    && /^\s+(?:giao|tạo|tao|assign)(?![\p{L}\p{N}])/iu.test(value.slice(mention.location + mention.length)));
  const bareGivingQuery = has(value, "^(?:tôi|toi|mình|minh)\\s+giao(?:\\s+cho\\s+ai)?[!?.,\\s]*$");
  const list = selfCreator || selfPic || Boolean(givingMention) || has(value, "list|liệt kê|liet ke|danh sách|danh sach|lọc|loc|xem|các|cac|những|nhung")
    || has(value, "tasks?\\s+(?:(?:nào|nao)\\s+)?(?:của|cua|do|đang|dang|chưa|chua|đã|da|quá hạn|qua han|p[012]|todo|done|not do|in progress)");
  if (!list || (!has(value, "tasks?|công việc|cong viec") && !bareGivingQuery && !givingMention)) return { intent: "unknown" };

  const filters = {};
  if (has(value, "chưa\\s+(?:xong|hoàn thành|hoàn tất|done)|chua\\s+(?:xong|hoan thanh|hoan tat|done)")) filters.open = true;
  else {
    const status = value.match(boundary("not do|không làm|khong lam|in progress|đang làm|dang lam|đang thực hiện|dang thuc hien|todo|to do|done|hoàn thành|hoan thanh|đã xong|da xong"))?.[0];
    if (status) filters.status = normalizeStatus(status) || normalizeStatus(extractRequestedStatus(status));
  }
  const priority = value.match(boundary("p[012]"))?.[0];
  if (priority) filters.priority = priority.toUpperCase();
  const person = mentions.find((mention) => mention.email || mention.user_email || mention.email_address);
  const creator = value.match(boundary("(?:creator|người tạo|nguoi tao)\\s*:?\\s*(@?[^\\s,;!?]+)"))
    || value.match(boundary("do\\s+(@?[^\\s,;!?]+)\\s+(?:tạo|tao)"));
  const owner = value.match(boundary("(?:của|cua|pic)\\s*:?\\s*(@?[^\\s,;!?]+)"));
  const email = value.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu)?.[0];
  const resolveIdentity = (match) => {
    if (has(match[1], "^(?:tôi|toi|mình|minh)$")) return senderEmail || "__missing_sender__";
    const mentioned = mentions.find((mention) => mention.location >= match.index && mention.location < match.index + match[0].length);
    return mentioned?.email || mentioned?.user_email || mentioned?.email_address || match[1];
  };
  const cleanIdentity = (identity) => String(identity).replace(/^@/, "").toLowerCase();
  if (owner) filters.pic = cleanIdentity(resolveIdentity(owner));
  if (creator) filters.creator = cleanIdentity(resolveIdentity(creator));
  if (selfCreator) filters.creator = cleanIdentity(senderEmail || "__missing_sender__");
  if (selfPic) filters.pic = cleanIdentity(senderEmail || "__missing_sender__");
  if (givingMention) filters.creator = cleanIdentity(givingMention.email || givingMention.user_email || givingMention.email_address);
  if (!owner && !creator && !selfCreator && !selfPic && !givingMention && (person || email)) filters.pic = cleanIdentity(person?.email || person?.user_email || person?.email_address || email);

  if (has(value, "quá hạn|qua han|overdue")) filters.deadline = { scope: "overdue", before: referenceDate };
  else if (has(value, "hôm nay|hom nay|today")) filters.deadline = { scope: "today", from: referenceDate, to: referenceDate };
  else if (has(value, "tuần này|tuan nay|this week")) {
    const date = new Date(`${referenceDate}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    const from = date.toISOString().slice(0, 10);
    date.setUTCDate(date.getUTCDate() + 6);
    filters.deadline = { scope: "this_week", from, to: date.toISOString().slice(0, 10) };
  } else {
    const month = value.match(boundary("(?:tháng|thang)\\s+(\\d{1,2})(?:[/.-](\\d{4}))?"));
    if (month || has(value, "tháng này|thang nay")) {
      const monthNumber = month ? Number(month[1]) : Number(referenceDate.slice(5, 7));
      const year = month?.[2] || referenceDate.slice(0, 4);
      const from = normalizeDeadline(`01/${monthNumber}/${year}`, referenceDate);
      if (from) {
        const lastDay = new Date(Date.UTC(Number(year), monthNumber, 0)).getUTCDate();
        filters.deadline = { scope: "month", from: sheetDateToIso(from), to: sheetDateToIso(normalizeDeadline(`${lastDay}/${monthNumber}/${year}`, referenceDate)) };
      }
    }
  }
  return { intent: "list_tasks", filters };
}

function hasAssignmentPic(text, payload) {
  const message = payload?.event?.message || {};
  // Remove sender fallback: an implicit sender PIC must not turn greetings into task drafts.
  const hints = extractPayloadHints(text, { event: { message: { ...message, sender: {} } } });
  const people = verifiedMentions(message.text?.content ?? message.text?.plain_text ?? text, payload)
    .filter((mention) => mention.email || mention.user_email || mention.email_address || mention.employee_code);
  if (hints.pic || people.length || extractLabeledFields(text).pic) return true;
  if (classifyNoPicIntent(text, { payload }).intent !== "unknown" || detectTaskIntent(text)) return false;
  return isSelfReference(text)
    || has(text, "(?:giao cho|assign to|phụ trách|phu trach|log task cho)\\s+(?:tôi|toi|mình|minh|em)");
}

function sheetDateToIso(value) {
  const match = String(value || "").match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return null;
  const [, month, day, year] = match;
  const iso = `${year}-${month}-${day}`;
  const date = new Date(`${iso}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

function selectTasks(tasks, filters = {}) {
  const samePerson = (actual, expected) => {
    const identity = String(expected).trim().toLowerCase();
    const email = String(actual || "").trim().toLowerCase();
    return email === identity || (!identity.includes("@") && email.split("@")[0] === identity);
  };
  return tasks.filter((task) => {
    const status = normalizeStatus(task.status);
    if (filters.status && status !== filters.status) return false;
    if (filters.open && ["DONE", "NOT DO"].includes(status)) return false;
    if (filters.pic && !samePerson(task.pic, filters.pic)) return false;
    if (filters.creator && !samePerson(task.creator, filters.creator)) return false;
    if (filters.priority && task.priority !== filters.priority) return false;
    if (filters.deadline) {
      const date = sheetDateToIso(task.deadline);
      const { before, from, to } = filters.deadline;
      if (!date || (before && (date >= before || ["DONE", "NOT DO"].includes(status))) || (from && date < from) || (to && date > to)) return false;
    }
    return true;
  }).sort((a, b) => (sheetDateToIso(a.deadline) || "9999").localeCompare(sheetDateToIso(b.deadline) || "9999") || Number(a.id) - Number(b.id));
}

function taskSheetLink(spreadsheetId) {
  return spreadsheetId ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit` : null;
}

function formatTaskList(tasks, filters, spreadsheetId) {
  const descriptions = [filters.status, filters.open ? "chưa xong" : null, filters.pic ? `PIC: ${filters.pic}` : null,
    filters.creator ? `người tạo: ${filters.creator}` : null, filters.priority,
    filters.deadline ? ({ overdue: "quá hạn", today: "hôm nay", this_week: "deadline tuần này", month: `deadline ${filters.deadline.from?.slice(0, 7)}` })[filters.deadline.scope] : null].filter(Boolean);
  const header = `Danh sách task (${descriptions.join(", ") || "tất cả"}): ${tasks.length} task.`;
  if (!tasks.length) return `${header}\nKhông có task nào khớp yêu cầu.`;
  const line = (value) => String(value || "—").replace(/[\r\n\t]+/g, " ");
  const lines = tasks.slice(0, TASK_LIST_LIMIT).map((task) => `#${task.id} · ${line(task.task)} · ${line(task.pic)} · ${line(task.status)} · ${line(task.deadline)} · ${line(task.priority)}`);
  if (tasks.length > TASK_LIST_LIMIT) lines.push(`… và ${tasks.length - TASK_LIST_LIMIT} task nữa`, taskSheetLink(spreadsheetId));
  return [header, ...lines].filter(Boolean).join("\n");
}

export { classifyNoPicIntent, hasAssignmentPic, isSelfReference, selectTasks, formatTaskList, taskSheetLink, TASK_LIST_LIMIT };

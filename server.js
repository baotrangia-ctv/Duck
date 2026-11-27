import { resolveEnvNames } from "./src/env-names.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { createFeedbackFlow, shouldProcessFeedback } from "./src/feedback-flow.js";
import { createFeedbackExtractor } from "./src/feedback-extractor.js";
import { FeedbackSheetsClient } from "./src/feedback-sheets.js";
import { feedbackConfiguration } from "./src/feedback-config.js";
import { createTaskExtractor, extractPayloadHints } from "./src/task-extractor.js";
import { GoogleSheetsClient } from "./src/google-sheets.js";
import { GoogleServiceAccountTokenProvider } from "./src/google-service-account.js";
import { createAllowlist } from "./src/allowlist.js";
import { authorizeRequest, isLoopbackHost, isSameOrigin } from "./src/access-control.js";
import { canonicalLoginRedirect, createGoogleLogin } from "./src/google-login.js";
import { describeRedirectUri } from "./src/oauth-redirect.js";
import {
  createSessionManager,
  getCookieValue,
  loadOrCreateSessionSecret,
  SESSION_COOKIE,
} from "./src/session.js";
import {
  SeaTalkClient,
  buildConfirmationMessage,
  buildConfirmedMessage,
  buildSheetTaskUpdateMessage,
  buildSheetTaskUpdatedMessage,
  buildTaskClarificationMessage,
  buildTaskAssignmentMessage,
  buildTaskAssignmentUpdatedMessage,
  resolveDeadlineQuickPick,
} from "./src/seatalk.js";
import {
  isClarificationClickAuthorized,
  isConfirmationClickAuthorized,
  isSheetRowUpdateAuthorized as isSheetRowUpdateAuthorizedByEmail,
  isSheetUpdateClickAuthorized,
  isTaskMessageUpdateAuthorized,
} from "./src/confirmation-auth.js";
import { handleTaskAcknowledgement as processTaskAcknowledgement } from "./src/task-acknowledgement.js";
import { handleTaskDone } from "./src/task-done.js";
import { isBotAddressed } from "./src/message-mentions.js";
import { createNoPicFlow } from "./src/no-pic-flow.js";
import { createGithubRepoRegistry } from "./src/github-repos.js";
import { createGithubPoller } from "./src/github-poller.js";
import { createGithubSettings } from "./src/github-settings.js";
import { GithubSheetsClient } from "./src/github-sheets.js";
import { createGithubWatcher } from "./src/github-watch.js";
import { parseReminderCommand, handleTaskReminder } from "./src/task-reminder.js";
import { parseConfirmationButtonValue } from "./src/confirmation-routing.js";
import {
  detectTaskIntent,
  extractRequestedStatus,
  isStatusOnlyUpdate,
  resolveSheetUpdatePicEmployeeCode,
} from "./src/sheet-task-updates.js";
import {
  createPendingClarification,
  createTask,
  createThreadSession,
  findTaskByMessageId,
  getRecentTasks,
  reopenTaskForConfirmation,
  resolveTaskRoute,
} from "./src/thread-sessions.js";

const root = fileURLToPath(new URL(".", import.meta.url));
const publicDir = join(root, "public");

function loadEnvFile() {
  const envPath = join(root, ".env");
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  }
}

loadEnvFile();
const runtimeEnv = resolveEnvNames(process.env);
const port = Number.parseInt(process.env.PORT || "3030", 10);
const host = process.env.HOST || "0.0.0.0";
const signingSecret = runtimeEnv.TASKS_SEATALK_SIGNING_SECRET || "";
const authDisabled = process.env.AUTH_DISABLED === "true";
if (authDisabled && !isLoopbackHost(host)) {
  console.error("AUTH_DISABLED=true is allowed only when HOST is 127.0.0.1, localhost, or ::1.");
  process.exit(1);
}
if (authDisabled) {
  console.warn([
    "CẢNH BÁO: AUTH_DISABLED=true — dashboard và API đang mở, đăng nhập với local@dev. Gỡ biến này để bật đăng nhập Google.",
    "Chỉ dùng chế độ này cho kiểm tra tự động trên máy local.",
  ].join("\n"));
}
if (!signingSecret) {
  console.warn("WARNING: TASKS_SEATALK_SIGNING_SECRET is empty; the SeaTalk webhook accepts unsigned requests.");
  if (!isLoopbackHost(host)) {
    console.error("TASKS_SEATALK_SIGNING_SECRET is required when HOST is not loopback because auth does not protect the webhook.");
    process.exit(1);
  }
}
const seatalk = new SeaTalkClient({
  appId: runtimeEnv.TASKS_SEATALK_APP_ID || "",
  appSecret: runtimeEnv.TASKS_SEATALK_APP_SECRET || "",
  accessToken: runtimeEnv.TASKS_SEATALK_ACCESS_TOKEN || "",
  baseUrl: process.env.SEATALK_API_BASE_URL || "https://openapi.seatalk.io",
});
const chatflowUrl = process.env.CHATFLOW_API_URL || "";
const chatflowToken = process.env.CHATFLOW_API_TOKEN || "";
const googleSheetsWriteEnabled = String(runtimeEnv.TASKS_GOOGLE_SHEETS_WRITE_ENABLED || "false").toLowerCase() === "true";
const googleOAuthRedirectUri = process.env.GOOGLE_OAUTH_REDIRECT_URI || `http://localhost:${port}/auth/google/callback`;
const googleOAuthRedirectExplicit = Boolean(process.env.GOOGLE_OAUTH_REDIRECT_URI);
const googleServiceAccountKeyPath = resolve(root, process.env.GOOGLE_SERVICE_ACCOUNT_KEY_PATH || ".auth/google-service-account.json");
const taskExtractor = createTaskExtractor({
  provider: process.env.TASK_EXTRACTOR || "auto",
  chatflowUrl,
  chatflowToken,
  holidayDates: process.env.HOLIDAY_DATES || "",
  compassBaseUrl: process.env.COMPASS_BASE_URL || "https://compass.llm.shopee.io/compass-api/v1",
  compassApiKey: process.env.COMPASS_API_KEY || "",
  compassModel: process.env.COMPASS_MODEL || "compass-max",
});
const googleTokenProvider = new GoogleServiceAccountTokenProvider({ keyPath: googleServiceAccountKeyPath });
const googleSheets = new GoogleSheetsClient({
  spreadsheetId: runtimeEnv.TASKS_GOOGLE_SHEETS_SPREADSHEET_ID || "",
  sheetName: runtimeEnv.TASKS_GOOGLE_SHEETS_SHEET_NAME || "Sheet1",
  range: runtimeEnv.TASKS_GOOGLE_SHEETS_RANGE || "A:I",
  tokenProvider: googleTokenProvider,
});
let feedbackConfig;
try {
  feedbackConfig = feedbackConfiguration({
    appId: process.env.FEEDBACK_SEATALK_APP_ID,
    appSecret: process.env.FEEDBACK_SEATALK_APP_SECRET,
    accessToken: process.env.FEEDBACK_SEATALK_ACCESS_TOKEN,
    signingSecret: process.env.FEEDBACK_SEATALK_SIGNING_SECRET,
    spreadsheetId: process.env.FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID,
    sheetName: process.env.FEEDBACK_GOOGLE_SHEETS_SHEET_NAME,
    range: process.env.FEEDBACK_GOOGLE_SHEETS_RANGE,
    writeEnabled: process.env.FEEDBACK_GOOGLE_SHEETS_WRITE_ENABLED,
    provider: process.env.FEEDBACK_EXTRACTOR,
  }, { loopback: isLoopbackHost(host) });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
if (!feedbackConfig.enabled) console.info("Feedback Collection: disabled.");

const tasksBot = {
  id: "tasks", seatalk, signingSecret, sheets: googleSheets, extractor: taskExtractor,
  writeEnabled: googleSheetsWriteEnabled,
};

const feedbackBot = {
  id: "feedback", signingSecret: feedbackConfig.signingSecret, enabled: feedbackConfig.enabled,
  writeEnabled: feedbackConfig.writeEnabled,
  seatalk: new SeaTalkClient({ appId: feedbackConfig.appId, appSecret: feedbackConfig.appSecret, accessToken: feedbackConfig.accessToken, baseUrl: process.env.SEATALK_API_BASE_URL || "https://openapi.seatalk.io" }),
  sheets: new FeedbackSheetsClient({ spreadsheetLabel: "FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID", spreadsheetId: feedbackConfig.spreadsheetId, sheetName: feedbackConfig.sheetName, range: feedbackConfig.range, tokenProvider: googleTokenProvider }),
  extractor: createFeedbackExtractor({
    provider: feedbackConfig.provider, chatflowUrl, chatflowToken,
    compassBaseUrl: process.env.COMPASS_BASE_URL || "https://compass.llm.shopee.io/compass-api/v1",
    compassApiKey: process.env.COMPASS_API_KEY || "", compassModel: process.env.COMPASS_MODEL || "compass-max",
  }),
};
const feedbackDrafts = new Map();
const feedbackFlow = createFeedbackFlow(feedbackBot, { updateProcessing, drafts: feedbackDrafts });
const noPicFlow = createNoPicFlow({ seatalk, googleSheets, updateProcessing });

const authAllowlist = createAllowlist({
  path: resolve(root, process.env.AUTH_ALLOWLIST_PATH || ".auth/allowlist.json"),
});
const authSessionSecret = loadOrCreateSessionSecret({
  envSecret: process.env.AUTH_SESSION_SECRET || "",
  secretPath: resolve(root, ".auth/session-secret"),
});
const sessionManager = createSessionManager({
  secret: authSessionSecret,
  ttlDays: process.env.AUTH_SESSION_TTL_DAYS || "30",
  secure: googleOAuthRedirectUri.startsWith("https://"),
});
if (!authDisabled) {
  console.log(`Google login: redirect URI sent to Google = ${googleOAuthRedirectUri} (phải nằm trong "Authorized redirect URIs" của OAuth client).`);
  const redirectDescription = describeRedirectUri({
    redirectUri: googleOAuthRedirectUri,
    port,
    host,
    explicit: googleOAuthRedirectExplicit,
  });
  for (const warning of redirectDescription.warnings) console.warn(`Google login: ${warning}`);
  console.log("Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client IDs (loại Web application) → Authorized redirect URIs.");

  const missing = [
    !process.env.GOOGLE_OAUTH_CLIENT_ID && "GOOGLE_OAUTH_CLIENT_ID",
    !process.env.GOOGLE_OAUTH_CLIENT_SECRET && "GOOGLE_OAUTH_CLIENT_SECRET",
    !googleOAuthRedirectUri && "GOOGLE_OAUTH_REDIRECT_URI",
  ].filter(Boolean);
  if (missing.length) console.warn(`Google login: config missing ${missing.join(", ")}`);
}
const googleLogin = createGoogleLogin({
  clientId: process.env.GOOGLE_OAUTH_CLIENT_ID || "",
  clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET || "",
  redirectUri: googleOAuthRedirectUri,
  stateSecret: authSessionSecret,
  allowlist: authAllowlist,
  sessionManager,
});
// GitHub PR alerts use a dedicated outbound-only SeaTalk app.
const githubSheets = new GithubSheetsClient({
  spreadsheetId: process.env.GITHUB_REPOS_SPREADSHEET_ID || runtimeEnv.TASKS_GOOGLE_SHEETS_SPREADSHEET_ID || "",
  sheetName: process.env.GITHUB_REPOS_SHEET_NAME || "GitHubRepos",
  tokenProvider: googleTokenProvider,
});
const githubSettings = createGithubSettings({
  sheets: githubSheets,
  sheetName: process.env.GITHUB_SETTINGS_SHEET_NAME || "GitHubSettings",
  path: resolve(root, ".data/github-settings.json"),
  envGroupId: String(process.env.GITHUB_ALERT_SEATALK_GROUP_ID || "").trim(),
});
const githubRegistry = createGithubRepoRegistry({
  sheets: githubSheets,
  path: resolve(root, process.env.GITHUB_REPOS_PATH || ".data/github-repos.json"),
  seeds: process.env.GITHUB_WATCH_REPOS || "",
});
const githubWatcher = createGithubWatcher({
  secret: process.env.GITHUB_WEBHOOK_SECRET || "",
  settings: githubSettings,
  getGroupId: () => githubSettings.getGroupId(),
  seatalk: new SeaTalkClient({
    appId: process.env.GITHUB_SEATALK_APP_ID || "",
    appSecret: process.env.GITHUB_SEATALK_APP_SECRET || "",
    accessToken: process.env.GITHUB_SEATALK_ACCESS_TOKEN || "",
    baseUrl: process.env.SEATALK_API_BASE_URL || "https://openapi.seatalk.io",
  }),
  registry: githubRegistry,
  broadcast: (packet) => broadcast(packet),
});
const githubPoller = createGithubPoller({
  token: process.env.GITHUB_TOKEN || "",
  intervalSeconds: process.env.GITHUB_POLL_INTERVAL_SECONDS || 30,
  path: resolve(root, process.env.GITHUB_POLL_STATE_PATH || ".data/github-poll-state.json"),
  apiBaseUrl: process.env.GITHUB_API_BASE_URL || "https://api.github.com",
  registry: githubRegistry,
  watcher: githubWatcher,
});
githubWatcher.attachPoller(githubPoller);
const githubModes = [process.env.GITHUB_WEBHOOK_SECRET ? "webhook" : "", githubPoller.enabled ? "polling" : ""].filter(Boolean);
console.info(`GitHub PR alerts: ${githubModes.join(" + ") || "disabled"}`);
const maxMessages = 100;
const messages = [];
const clients = new Set();
const threadSessions = new Map();
const confirmationDrafts = new Map();
const sheetUpdateDrafts = new Map();
const sheetMessageReferences = new Map();

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function sendJson(response, statusCode, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(body);
}

function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error("Request body is too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function getHeader(request, name) {
  const value = request.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value || "";
}

function signaturesMatch(rawBody, receivedSignature, context = tasksBot) {
  const { signingSecret } = context;
  if (!signingSecret) return true;
  if (!receivedSignature) return false;

  const expected = createHash("sha256")
    .update(Buffer.concat([rawBody, Buffer.from(signingSecret, "latin1")]))
    .digest("hex");
  const received = Buffer.from(receivedSignature.trim().toLowerCase(), "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");

  return (
    received.length === expectedBuffer.length &&
    timingSafeEqual(received, expectedBuffer)
  );
}

function toIsoTime(timestamp) {
  if (typeof timestamp !== "number") return new Date().toISOString();
  const milliseconds = timestamp > 10_000_000_000 ? timestamp : timestamp * 1000;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function parseSeaTalkEvent(payload) {
  const eventType = payload?.event_type || "unknown";
  const event = payload?.event || {};
  const message = event?.message || payload?.message || {};
  const sender = event?.sender || event?.user || event?.from || message?.sender || {};
  const text =
    message?.text?.content ||
    message?.text?.plain_text ||
    message?.plain_text ||
    message?.content ||
    event?.text?.content ||
    event?.text?.plain_text ||
    event?.content ||
    "";

  if (eventType === "interactive_message_click") {
    const clicker = event?.clicker || event?.sender || event?.user || event;
    return {
      kind: "interaction",
      title: `Bấm nút ${event?.button_value || event?.value || "interactive"}`,
      sender: clicker.name || clicker.employee_code || clicker.seatalk_id || "Không rõ người dùng",
      senderId: clicker.seatalk_id || event?.seatalk_id || clicker.employee_code || event?.employee_code || null,
      seatalkId: clicker.seatalk_id || event?.seatalk_id || null,
      employeeCode: clicker.employee_code || event?.employee_code || null,
      email: clicker.email || event?.email || null,
      messageId: event?.message_id || event?.message?.message_id || null,
      buttonValue: event?.button_value || event?.value || event?.button?.value || "",
      eventType,
    };
  }

  if ([
    "message_from_bot_subscriber",
    "new_bot_subscriber_message",
    "new_mentioned_message_received_from_group_chat",
    "new_mentioned_message_received_from_thread",
    "new_message_received_from_thread",
    "message",
  ].includes(eventType)) {
    const messageId = event?.message_id || message.message_id || message.id || payload?.event_id || null;
    return {
      kind: "message",
      title: typeof text === "string" && text.trim() ? text.trim() : "Tin nhắn không có nội dung văn bản",
      text: typeof text === "string" ? text.trim() : "",
      sender: sender.name || event.employee_name || event.sender_name || event.employee_code || sender.employee_code || "Không rõ người gửi",
      senderId: sender.seatalk_id || event.seatalk_id || event.sender_id || sender.employee_code || event.employee_code || null,
      seatalkId: sender.seatalk_id || event.seatalk_id || null,
      employeeCode: sender.employee_code || event.employee_code || null,
      email: sender.email || event.email || null,
      messageId,
      quotedMessageId: message.quoted_message_id || message.quotedMessageId || event.quoted_message_id || null,
      groupId: event.group_id || event.group?.group_id || null,
      threadId: event.thread_id || message.thread_id || event.thread?.thread_id || message.thread?.thread_id || (event.group_id || event.group?.group_id ? messageId : null),
      messageType: message.tag || "text",
      eventType,
    };
  }

  if (eventType === "new_bot_subscriber") {
    return {
      kind: "subscriber",
      title: "Có người đăng ký bot mới",
      sender: event.employee_code || "Không rõ người dùng",
      messageType: "system",
      eventType,
    };
  }

  return {
    kind: eventType === "event_verification" ? "verification" : "event",
    title: eventType === "event_verification" ? "SeaTalk đang xác minh callback URL" : "Sự kiện SeaTalk mới",
    sender: event.employee_code || "SeaTalk",
    messageType: message.tag || "event",
    eventType,
  };
}

function initialProcessingState(context = tasksBot) {
  const taskExtractor = context.extractor;
  return {
    extraction: {
      status: taskExtractor.configured ? "queued" : "rules",
      provider: taskExtractor.provider,
      source: "",
      taskId: null,
      task: null,
      pic: null,
      deadline: null,
      taskContent: null,
      priority: null,
      taskStatus: "TODO",
      creator: null,
      createdAt: null,
      updatedAt: null,
      error: "",
    },
    sheet: {
      status: "awaiting_confirmation",
      rowNumber: null,
      updatedRange: "",
      error: "",
    },
    confirmation: {
      status: "queued",
      draftId: null,
      messageId: null,
      error: "",
    },
  };
}

function addMessage(payload, receivedAt = new Date().toISOString(), context = tasksBot) {
  const parsed = parseSeaTalkEvent(payload);
  const id = payload?.event_id || parsed.messageId || `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const existing = messages.find((message) => message.id === id && (message.bot || "tasks") === context.id);
  if (existing) return { record: existing, duplicate: true };

  const record = {
    id,
    receivedAt,
    bot: context.id,
    timestamp: toIsoTime(payload?.timestamp),
    appId: payload?.app_id || "",
    parsed,
    payload,
    processing: parsed.kind === "message" ? initialProcessingState(context) : null,
  };

  messages.unshift(record);
  let retained = 0;
  for (let index = 0; index < messages.length; index += 1) {
    if ((messages[index].bot || "tasks") === context.id && ++retained > maxMessages) {
      messages.splice(index--, 1);
    }
  }
  broadcast({ type: "message", message: record });
  return { record, duplicate: false };
}

function findTaskRecord(recordId) {
  return messages.find((item) => item.id === recordId && (item.bot || "tasks") === "tasks");
}

function updateProcessing(record, patch) {
  const current = record.processing || initialProcessingState();
  record.processing = {
    ...current,
    ...patch,
    extraction: { ...current.extraction, ...(patch.extraction || {}) },
    sheet: { ...current.sheet, ...(patch.sheet || {}) },
    confirmation: { ...current.confirmation, ...(patch.confirmation || {}) },
  };
  broadcast({ type: "processing", id: record.id, bot: record.bot || "tasks", processing: record.processing });
}

function conversationKey(parsed) {
  if (parsed?.groupId) return `group:${parsed.groupId}:thread:${parsed.threadId || parsed.messageId || "unknown"}`;
  if (parsed?.employeeCode) return `single:${parsed.employeeCode}`;
  if (parsed?.senderId) return `sender:${parsed.senderId}`;
  return null;
}

function threadTarget(parsed, existing = null) {
  return {
    groupId: parsed?.groupId || existing?.groupId || null,
    employeeCode: parsed?.employeeCode || existing?.employeeCode || null,
    threadId: parsed?.threadId || existing?.threadId || null,
  };
}

function normalizeEmail(value) {
  const text = String(value || "").trim().toLowerCase();
  return text && text.includes("@") ? text : null;
}

function resolvePicEmployeeCode(record, draft, task) {
  const payload = record?.payload || {};
  const message = payload?.event?.message || payload?.message || {};
  const sender = message?.sender || payload?.event?.sender || payload?.sender || {};
  const draftPic = normalizeEmail(draft?.pic);
  const senderEmail = normalizeEmail(sender.email || sender.user_email || sender.email_address);
  const senderEmployeeCode = sender.employee_code || sender.employeeCode || null;
  const mentions = Array.isArray(message?.text?.mentioned_list) ? message.text.mentioned_list : [];
  const nonRoutingMentions = mentions.filter((mention) => Number.isInteger(mention?.location) && mention.location > 0);
  const matchingMention = nonRoutingMentions.find((mention) => {
    const mentionEmail = normalizeEmail(mention.email || mention.user_email || mention.email_address);
    return mention.employee_code && (mentionEmail === draftPic || nonRoutingMentions.length === 1);
  });

  if (matchingMention?.employee_code) return matchingMention.employee_code;
  if (task?.picEmployeeCode) return task.picEmployeeCode;
  if (senderEmployeeCode && (!draftPic || senderEmail === draftPic)) return senderEmployeeCode;
  return null;
}

function getThreadSession(record) {
  const key = conversationKey(record.parsed);
  if (!key) return null;
  const existing = threadSessions.get(key);
  if (existing) {
    existing.target = threadTarget(record.parsed, existing.target);
    return existing;
  }
  const session = createThreadSession(key, threadTarget(record.parsed));
  threadSessions.set(key, session);
  return session;
}

function findSessionTaskByMessageId(messageId) {
  for (const session of threadSessions.values()) {
    const task = findTaskByMessageId(session, messageId);
    if (task) return { session, task };
  }
  return null;
}

function rememberSheetMessage(messageId, taskId) {
  const value = String(messageId || "").trim();
  if (!value || taskId === null || taskId === undefined) return;
  sheetMessageReferences.set(value, { taskId: Number(taskId) });
}

function createNewTask(session, record) {
  const createdAt = record.timestamp || record.receivedAt;
  return createTask(session, {
    draftId: `draft-${randomBytes(12).toString("hex")}`,
    recordId: record.id,
    createdAt,
    lastActivityAt: createdAt,
    creatorEmail: record.parsed.email || null,
    creatorEmployeeCode: record.parsed.employeeCode || null,
    creatorSeatalkId: record.parsed.seatalkId || null,
    sourceMessageId: record.parsed.messageId || null,
  });
}

function draftFromFields(fields, task, record) {
  const createdAt = task.createdAt || record.timestamp || record.receivedAt;
  return {
    shortId: task.shortId,
    task: fields.taskContent,
    pic: fields.pic,
    deadline: fields.deadline,
    priority: fields.priority,
    status: fields.status || "TODO",
    creator: normalizeEmail(task.creatorEmail) || "",
    createdAt,
    updatedAt: new Date().toISOString(),
  };
}

function missingRequiredFields(task) {
  return [
    ["PIC", task.pic],
    ["Deadline", task.deadline],
    ["Task", task.task],
  ].filter(([, value]) => !String(value || "").trim()).map(([field]) => field);
}

async function sendConfirmationCard(record, session, task, draft, { skipSend = false } = {}) {
  if (task.confirmationValue) confirmationDrafts.delete(task.confirmationValue);
  task.confirmationValue = null;
  task.confirmationMessageId = null;

  if (skipSend || !record.parsed.groupId && !record.parsed.employeeCode) {
    updateProcessing(record, {
      sheet: { status: skipSend ? "skipped" : "awaiting_confirmation" },
      confirmation: { status: "not_attempted", draftId: task.draftId, messageId: null },
    });
    return;
  }
  if (!seatalk.isConfigured()) {
    updateProcessing(record, {
      confirmation: {
        status: "not_configured",
        draftId: task.draftId,
        error: "Chưa cấu hình TASKS_SEATALK_APP_ID/TASKS_SEATALK_APP_SECRET hoặc TASKS_SEATALK_ACCESS_TOKEN để gửi card Confirm.",
      },
    });
    return;
  }

  const confirmationValue = `task:confirm:${task.draftId}`;
  task.confirmationValue = confirmationValue;
  confirmationDrafts.set(confirmationValue, {
    threadKey: session.key,
    shortId: task.shortId,
    recordId: record.id,
    draftId: task.draftId,
  });

  updateProcessing(record, { confirmation: { status: "sending", draftId: task.draftId, error: "" } });
  try {
    const message = buildConfirmationMessage(draft, confirmationValue);
    const result = await seatalk.sendReply(session.target, message);
    task.confirmationMessageId = result?.message_id || null;
    updateProcessing(record, {
      confirmation: { status: "sent", draftId: task.draftId, messageId: task.confirmationMessageId, error: "" },
    });
  } catch (error) {
    confirmationDrafts.delete(confirmationValue);
    task.confirmationValue = null;
    updateProcessing(record, {
      confirmation: { status: "failed", draftId: task.draftId, error: error.message },
    });
  }
}

async function redrawConfirmationCard(record, session, task, draft) {
  try {
    if (!task.confirmationMessageId || !task.confirmationValue) {
      throw new Error("Thiếu message_id hoặc callback value của card xác nhận để cập nhật.");
    }
    await seatalk.updateInteractiveMessage(
      task.confirmationMessageId,
      buildConfirmationMessage(draft, task.confirmationValue),
    );
    updateProcessing(record, {
      extraction: {
        deadline: draft.deadline,
        priority: draft.priority,
        updatedAt: draft.updatedAt,
      },
      confirmation: {
        status: "sent",
        draftId: task.draftId,
        messageId: task.confirmationMessageId,
        error: "",
      },
    });
  } catch (error) {
    console.error("SeaTalk confirmation card update failed; resending:", error.message);
    await sendConfirmationCard(record, session, task, draft);
  }
}

function sheetTaskTarget(record) {
  return threadTarget(record.parsed);
}

function isSheetRowUpdateAuthorized(record, task) {
  return isSheetRowUpdateAuthorizedByEmail(record, task);
}

function findInMemoryTaskBySheetId(taskId) {
  let match = null;
  for (const session of threadSessions.values()) {
    for (const task of session.tasks.values()) {
      if (String(task.taskId ?? "") !== String(taskId ?? "")) continue;
      if (task.picEmployeeCode) return task;
      match ||= task;
    }
  }
  return match;
}

async function sendSheetUpdateText(record, text) {
  if (!seatalk.isConfigured()) return;
  try {
    await seatalk.sendReply(sheetTaskTarget(record), {
      tag: "text",
      text: { format: 2, content: text },
    });
  } catch (error) {
    console.error("SeaTalk Sheet update reply failed:", error.message);
  }
}

function createSheetUpdateDraft(record, sheetTask, { picEmployeeCode = null } = {}) {
  const updateId = `update-${randomBytes(12).toString("hex")}`;
  const pending = {
    updateId,
    rowNumber: sheetTask.rowNumber,
    taskId: sheetTask.id,
    fields: { ...sheetTask },
    target: sheetTaskTarget(record),
    recordId: record.id,
    picEmail: normalizeEmail(sheetTask.pic),
    picEmployeeCode,
    creatorEmail: normalizeEmail(sheetTask.creator),
    messageId: null,
    fieldUpdatePromise: null,
    confirmPromise: null,
  };
  sheetUpdateDrafts.set(updateId, pending);
  return pending;
}

function applyNaturalSheetUpdate(record, pending, intent = null) {
  const hints = extractPayloadHints(record.parsed.text, record.payload);
  if (intent?.fields?.deadline && hints.deadline) pending.fields.deadline = hints.deadline;

  const priority = intent?.fields?.priority && /\b(?:priority|uu tien|muc do uu tien|do uu tien)\b/i.test(record.parsed.text || "")
    ? String(record.parsed.text || "").match(/\bP[0-2]\b/i)?.[0]?.toUpperCase()
    : null;
  if (priority) pending.fields.priority = priority;
  if (intent?.fields?.status) {
    const status = extractRequestedStatus(record.parsed.text);
    if (status) pending.fields.status = status;
  }
  return pending;
}

async function sendSheetUpdateCard(record, pending) {
  if (!seatalk.isConfigured()) {
    updateProcessing(record, { confirmation: { status: "not_configured", error: "Chưa cấu hình SeaTalk để gửi form cập nhật task." } });
    return;
  }
  updateProcessing(record, {
    sheet: { status: "awaiting_update_confirmation", rowNumber: pending.rowNumber },
    extraction: {
      taskId: pending.taskId,
      task: pending.fields.task,
      taskContent: pending.fields.task,
      pic: pending.fields.pic,
      deadline: pending.fields.deadline,
      priority: pending.fields.priority,
      taskStatus: pending.fields.status,
      creator: pending.fields.creator,
    },
    confirmation: { status: "sending", draftId: pending.updateId, error: "" },
  });
  try {
    const result = await seatalk.sendReply(pending.target, buildSheetTaskUpdateMessage(pending.fields, pending.updateId));
    pending.messageId = result?.message_id || null;
    rememberSheetMessage(pending.messageId, pending.taskId);
    updateProcessing(record, { confirmation: { status: "sent", draftId: pending.updateId, messageId: pending.messageId, error: "" } });
  } catch (error) {
    updateProcessing(record, { confirmation: { status: "failed", draftId: pending.updateId, error: error.message } });
  }
}

async function processSheetTaskUpdateById(record, taskId, intent = null) {
  if (!googleSheetsWriteEnabled) {
    updateProcessing(record, { sheet: { status: "paused", error: "TASKS_GOOGLE_SHEETS_WRITE_ENABLED đang là false." } });
    await sendSheetUpdateText(record, "Hệ thống đang tắt cập nhật Google Sheet.");
    return;
  }
  if (!googleSheets.isConfigured() || !googleSheets.isAuthorized()) {
    updateProcessing(record, { sheet: { status: "auth_required", error: "Google Sheets chưa sẵn sàng. Kiểm tra service account và quyền share Sheet." } });
    await sendSheetUpdateText(record, "Google Sheets chưa sẵn sàng. Kiểm tra service account và quyền share Sheet.");
    return;
  }

  try {
    const task = await googleSheets.findTaskById(taskId);
    if (!task) {
      updateProcessing(record, { sheet: { status: "not_found", error: "Không tìm thấy task phù hợp trong Google Sheet." } });
      await sendSheetUpdateText(record, `Không tìm thấy Sheet Task ID #${taskId}. Hãy kiểm tra lại ID trong DM của PIC hoặc quote đúng tin nhắn task.`);
      return;
    }
    if (!isSheetRowUpdateAuthorized(record, task)) {
      updateProcessing(record, { sheet: { status: "forbidden", error: "Chỉ PIC hoặc người tạo task mới được cập nhật task đã ghi Sheet." } });
      await sendSheetUpdateText(record, "Bạn không có quyền cập nhật task này. Chỉ PIC hoặc người tạo task mới được đổi Priority, Deadline hoặc Status.");
      return;
    }
    const inMemoryTask = findInMemoryTaskBySheetId(task.id);
    const picEmployeeCode = resolveSheetUpdatePicEmployeeCode({
      requesterEmail: record.parsed.email,
      picEmail: task.pic,
      requesterEmployeeCode: record.parsed.employeeCode,
      knownPicEmployeeCode: inMemoryTask?.picEmployeeCode,
    });
    const pending = applyNaturalSheetUpdate(record, createSheetUpdateDraft(record, task, { picEmployeeCode }), intent);
    if (isStatusOnlyUpdate(intent)) {
      sheetUpdateDrafts.delete(pending.updateId);
      await updateSheetStatusImmediately(record, pending);
      return;
    }
    await sendSheetUpdateCard(record, pending);
  } catch (error) {
    updateProcessing(record, { sheet: { status: "failed", error: error.message } });
    await sendSheetUpdateText(record, `Tìm task trong Google Sheet thất bại: ${error.message}`);
  }
}

async function updateSheetStatusImmediately(record, pending) {
  const updatedAt = new Date().toISOString();
  pending.fields.updatedAt = updatedAt;
  updateProcessing(record, {
    sheet: { status: "writing", rowNumber: pending.rowNumber, error: "" },
    extraction: {
      taskId: pending.taskId,
      task: pending.fields.task,
      taskContent: pending.fields.task,
      pic: pending.fields.pic,
      deadline: pending.fields.deadline,
      priority: pending.fields.priority,
      taskStatus: pending.fields.status,
      creator: pending.fields.creator,
      updatedAt,
    },
    confirmation: { status: "updating", error: "" },
  });
  try {
    const result = await googleSheets.updateTask(pending.rowNumber, { ...pending.fields, id: pending.taskId });
    await sendSheetUpdateText(
      record,
      buildTaskAssignmentUpdatedMessage({ ...pending.fields, taskId: pending.taskId }).text.content,
    );
    updateProcessing(record, {
      sheet: { status: "updated", rowNumber: result.rowNumber, updatedRange: result.updatedRange, error: "" },
      extraction: { taskId: result.taskId, updatedAt },
      confirmation: { status: "updated", draftId: null, messageId: null, error: "" },
    });
  } catch (error) {
    updateProcessing(record, {
      sheet: { status: "failed", error: error.message },
      confirmation: { status: "failed", error: error.message },
    });
    await sendSheetUpdateText(record, `Cập nhật Status trong Google Sheet thất bại: ${error.message}`);
  }
}

async function processSheetTaskUpdate(record, intent) {
  if (intent.taskId === null) {
    updateProcessing(record, { sheet: { status: "task_id_required", error: "Cần quote task hoặc nêu Sheet Task ID." } });
    await sendSheetUpdateText(
      record,
      "Vui lòng quote đúng tin nhắn task cần update hoặc nêu Sheet Task ID, ví dụ: Đổi deadline Task ID 5 sang thứ 6.",
    );
    return;
  }
  if (intent.fields.status && !extractRequestedStatus(record.parsed.text)) {
    await sendSheetUpdateText(record, "Vui lòng nêu Status mới: TODO, IN PROGRESS, DONE hoặc NOT DO.");
    updateProcessing(record, { sheet: { status: "status_value_required" } });
    return;
  }
  await processSheetTaskUpdateById(record, intent.taskId, intent);
}

async function updateSheetUpdateCard(pending, record) {
  try {
    if (!pending.messageId) throw new Error("Thiếu message_id của card cập nhật task.");
    await seatalk.updateInteractiveMessage(
      pending.messageId,
      buildSheetTaskUpdateMessage(pending.fields, pending.updateId),
    );
    updateProcessing(record, {
      extraction: { deadline: pending.fields.deadline, priority: pending.fields.priority, updatedAt: new Date().toISOString() },
      confirmation: { status: "sent", draftId: pending.updateId, messageId: pending.messageId, error: "" },
    });
  } catch (error) {
    console.error("Sheet update card redraw failed; resending:", error.message);
    await sendSheetUpdateCard(record, pending);
  }
}

async function updateSheetUpdateDraft(value, clickRecord) {
  const action = parseConfirmationButtonValue(value);
  if (!action || (action.kind !== "sheet_update_priority" && action.kind !== "sheet_update_deadline")) {
    return { handled: false, error: "Nút cập nhật Sheet không hợp lệ." };
  }
  const pending = sheetUpdateDrafts.get(action.updateId);
  if (!pending) return { handled: false, error: "Form cập nhật Sheet không còn tồn tại." };
  if (!isSheetUpdateClickAuthorized(clickRecord, pending)) return { handled: true, ignored: true };
  if (pending.fieldUpdatePromise) return pending.fieldUpdatePromise;

  const record = findTaskRecord(pending.recordId) || clickRecord;
  const nextValue = action.kind === "sheet_update_priority" ? action.value : resolveDeadlineQuickPick(action.value);
  if (!nextValue) return { handled: false, error: "Giá trị cập nhật không hợp lệ." };
  pending.fields[action.kind === "sheet_update_priority" ? "priority" : "deadline"] = nextValue;
  const promise = updateSheetUpdateCard(pending, record);
  pending.fieldUpdatePromise = promise;
  try {
    await promise;
    return { handled: true, updated: true };
  } finally {
    if (pending.fieldUpdatePromise === promise) pending.fieldUpdatePromise = null;
  }
}

async function confirmSheetUpdate(value, clickRecord) {
  const action = parseConfirmationButtonValue(value);
  if (!action || action.kind !== "sheet_update_confirm") return { handled: false, error: "Nút Confirm cập nhật Sheet không hợp lệ." };
  const pending = sheetUpdateDrafts.get(action.updateId);
  if (!pending) return { handled: false, error: "Form cập nhật Sheet không còn tồn tại." };
  if (!isSheetUpdateClickAuthorized(clickRecord, pending)) return { handled: true, ignored: true };
  if (pending.confirmPromise) return pending.confirmPromise;

  const record = findTaskRecord(pending.recordId) || clickRecord;
  updateProcessing(record, { sheet: { status: "writing", error: "" }, confirmation: { status: "writing", error: "" } });
  const promise = (async () => {
    try {
      pending.fields.updatedAt = new Date().toISOString();
      const result = await googleSheets.updateTask(pending.rowNumber, { ...pending.fields, id: pending.taskId });
      let notificationError = "";
      if (pending.picEmployeeCode) {
        try {
          const notification = await seatalk.sendSingleChat(
            pending.picEmployeeCode,
            buildTaskAssignmentUpdatedMessage({ ...pending.fields, taskId: pending.taskId }),
          );
          rememberSheetMessage(notification?.message_id, pending.taskId);
        } catch (error) {
          notificationError = error.message;
        }
      } else {
        notificationError = "Không xác định được employee_code của PIC để gửi DM cập nhật.";
      }

      let cardError = "";
      try {
        await seatalk.updateInteractiveMessage(
          pending.messageId,
          buildSheetTaskUpdatedMessage(pending.fields, pending.updateId),
        );
      } catch (error) {
        cardError = error.message;
      }
      const errorText = [notificationError, cardError].filter(Boolean).join(" ");
      updateProcessing(record, {
        sheet: { status: "updated", rowNumber: result.rowNumber, updatedRange: result.updatedRange, error: "" },
        extraction: { taskId: result.taskId, deadline: pending.fields.deadline, priority: pending.fields.priority, updatedAt: pending.fields.updatedAt },
        confirmation: { status: "updated", draftId: pending.updateId, messageId: pending.messageId, error: errorText },
      });
      sheetUpdateDrafts.delete(pending.updateId);
      return { handled: true, updated: true };
    } catch (error) {
      updateProcessing(record, { sheet: { status: "failed", error: error.message }, confirmation: { status: "failed", error: error.message } });
      await sendSheetUpdateText(record, `Cập nhật Google Sheet thất bại: ${error.message}`);
      return { handled: true, error: error.message };
    }
  })();
  pending.confirmPromise = promise;
  try {
    return await promise;
  } finally {
    if (pending.confirmPromise === promise) pending.confirmPromise = null;
  }
}

async function sendClarificationCard(record, session, clarification) {
  if (!seatalk.isConfigured()) {
    updateProcessing(record, {
      confirmation: {
        status: "not_configured",
        error: "Chưa cấu hình SeaTalk để gửi card chọn task.",
      },
    });
    return;
  }

  const tasks = getRecentTasks(session);
  const message = buildTaskClarificationMessage(
    record.parsed.text,
    clarification.clarifyId,
    tasks,
    session.tasks.size > tasks.length,
  );
  updateProcessing(record, { confirmation: { status: "clarifying", error: "" } });
  try {
    const result = await seatalk.sendReply(session.target, message);
    clarification.clarifyMessageId = result?.message_id || null;
    updateProcessing(record, {
      confirmation: { status: "clarification_sent", messageId: clarification.clarifyMessageId, error: "" },
    });
  } catch (error) {
    updateProcessing(record, { confirmation: { status: "failed", error: error.message } });
  }
}

function updateTaskFromDraft(task, draft, record) {
  task.fields = {
    taskContent: draft.task,
    pic: draft.pic,
    deadline: draft.deadline,
    priority: draft.priority,
    status: draft.status,
  };
  task.recordId = record.id;
  task.lastActivityAt = record.timestamp || record.receivedAt;
  task.history = [...task.history, record.parsed.text].filter(Boolean).slice(-6);
}

async function processTaskForTask(record, session, task, { skipSheet = false } = {}) {
  const context = task.fields ? { fields: task.fields, history: task.history } : null;
  const wasWritten = task.written;
  updateProcessing(record, {
    extraction: { status: taskExtractor.configured ? "extracting" : "rules", error: "" },
    sheet: { status: skipSheet ? "skipped" : "awaiting_confirmation", error: "" },
    confirmation: { status: "queued", draftId: task.draftId, error: "" },
  });

  let fields;
  try {
    fields = await taskExtractor.extract(record.parsed.text, record.payload, { context });
  } catch (error) {
    updateProcessing(record, {
      extraction: { status: "failed", error: error.message },
      sheet: { status: "not_attempted" },
      confirmation: { status: "not_attempted" },
    });
    return;
  }

  const draft = draftFromFields(fields, task, record);
  updateTaskFromDraft(task, draft, record);
  task.picEmployeeCode = resolvePicEmployeeCode(record, draft, task);

  updateProcessing(record, {
    extraction: {
      status: "complete",
      source: fields.source,
      task: draft.task,
      pic: draft.pic,
      deadline: draft.deadline,
      taskContent: draft.task,
      priority: draft.priority,
      taskStatus: draft.status,
      creator: draft.creator,
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
      taskId: task.taskId || null,
    },
  });

  if (wasWritten) {
    reopenTaskForConfirmation(task);
    await sendConfirmationCard(record, session, task, draft, { skipSend: skipSheet });
    return;
  }

  if (task.confirmationMessageId && task.confirmationValue && !skipSheet) {
    await redrawConfirmationCard(record, session, task, draft);
    return;
  }

  await sendConfirmationCard(record, session, task, draft, { skipSend: skipSheet });
}

function detectReferencedTaskIntent(text, taskId) {
  const direct = detectTaskIntent(text);
  if (direct) return direct;
  return detectTaskIntent(`Task ID ${taskId} ${text}`);
}

async function rejectUnsupportedSheetUpdate(record) {
  await sendSheetUpdateText(record, "Phase 2 hiện hỗ trợ đổi Priority, Deadline và Status. PIC chưa được hỗ trợ.");
  updateProcessing(record, { confirmation: { status: "unsupported_update" } });
}

async function requireReferencedSheetTaskUpdate(record, taskId) {
  const intent = detectReferencedTaskIntent(record.parsed.text, taskId);
  if (intent?.intent === "unsupported_update_existing_sheet_task") {
    await rejectUnsupportedSheetUpdate(record);
    return;
  }
  if (intent?.intent !== "update_existing_sheet_task") {
    await sendSheetUpdateText(record, "Hãy nêu rõ Priority, Deadline hoặc Status cần đổi khi quote task, ví dụ: Đổi status sang DONE.");
    updateProcessing(record, { sheet: { status: "update_fields_required" } });
    return;
  }
  if (intent.fields.status && !extractRequestedStatus(record.parsed.text)) {
    await sendSheetUpdateText(record, "Vui lòng nêu Status mới: TODO, IN PROGRESS, DONE hoặc NOT DO.");
    updateProcessing(record, { sheet: { status: "status_value_required" } });
    return;
  }
  await processSheetTaskUpdateById(record, taskId, intent);
}

async function processTask(record, { skipSheet = false } = {}) {
  const reminder = parseReminderCommand(record.parsed.text, record.payload);
  if (reminder) {
    if (skipSheet) {
      updateProcessing(record, {
        sheet: { status: "skipped", taskIds: reminder.taskIds },
        confirmation: { status: "skipped", error: "Chạy thử lệnh nhắc task; không đọc Sheet hoặc gửi tin nhắn." },
      });
      return;
    }
    updateProcessing(record, { sheet: { status: "reminding", error: "" }, confirmation: { status: "sending", error: "" } });
    const result = await handleTaskReminder(reminder.taskIds, record, {
      googleSheets, seatalk, rememberSheetMessage,
      resolvePicEmployeeCode: async (task) => findInMemoryTaskBySheetId(task.id)?.picEmployeeCode
        || await seatalk.getEmployeeCodeByEmail(task.pic),
    });
    const ids = (values) => values.length ? values.map((value) => `#${typeof value === "number" ? value : value.id}`).join(", ") : "không có";
    await sendSheetUpdateText(record, [
      `Đã gửi nhắc task: ${ids(result.sent)}.`,
      `Bỏ qua: ${result.skipped.length ? result.skipped.map(({ id, reason }) => `#${id} (${reason})`).join(", ") : "không có"}.`,
      `Thất bại: ${ids(result.failed)}.`,
    ].join("\n"));
    updateProcessing(record, {
      sheet: { status: "reminded", reminder: result },
      confirmation: { status: result.failed.length ? "reminder_partial_failure" : "reminded", error: result.failed.map(({ id, error }) => `#${id}: ${error}`).join("; ") },
    });
    return;
  }
  const intent = detectTaskIntent(record.parsed.text);
  if (intent?.intent === "unsupported_update_existing_sheet_task") {
    await rejectUnsupportedSheetUpdate(record);
    return;
  }

  const quotedTaskReference = record.parsed.quotedMessageId
    ? findSessionTaskByMessageId(record.parsed.quotedMessageId)
    : null;
  if (quotedTaskReference) {
    const { session, task } = quotedTaskReference;
    if (task.written) {
      if (!isTaskMessageUpdateAuthorized(record, task)) {
        updateProcessing(record, { confirmation: { status: "ignored", error: "Chỉ PIC hoặc người tạo task mới được cập nhật task đã ghi Sheet." } });
        return;
      }
      await requireReferencedSheetTaskUpdate(record, task.taskId);
      return;
    }
    if (!isTaskMessageUpdateAuthorized(record, task)) {
      updateProcessing(record, { confirmation: { status: "ignored", error: "Người gửi không có quyền cập nhật task này." } });
      return;
    }
    await processTaskForTask(record, session, task, { skipSheet });
    return;
  }

  const quotedSheetReference = record.parsed.quotedMessageId
    ? sheetMessageReferences.get(String(record.parsed.quotedMessageId))
    : null;
  if (quotedSheetReference) {
    await requireReferencedSheetTaskUpdate(record, quotedSheetReference.taskId);
    return;
  }

  if (record.parsed.quotedMessageId && (!intent || intent.taskId === null)) {
    await sendSheetUpdateText(record, "Không nhận diện được tin nhắn task được quote. Hãy quote lại đúng tin nhắn task hoặc nêu Sheet Task ID, ví dụ: Đổi deadline Task ID 5 sang thứ 6.");
    updateProcessing(record, { sheet: { status: "quoted_task_not_found" } });
    return;
  }

  if (intent?.intent === "update_existing_sheet_task") {
    await processSheetTaskUpdate(record, intent);
    return;
  }

  if (await noPicFlow.processMessage(record, { skipSheet })) return;

  const session = getThreadSession(record);
  if (!session) return;

  const route = resolveTaskRoute(session, record.parsed);
  if (route.kind === "update") {
    if (!isTaskMessageUpdateAuthorized(record, route.task)) {
      updateProcessing(record, { confirmation: { status: "ignored", error: "Người gửi không có quyền cập nhật task này." } });
      return;
    }
    await processTaskForTask(record, session, route.task, { skipSheet });
    return;
  }
  if (route.kind === "clarify") {
    const clarification = createPendingClarification(session, {
      recordId: record.id,
      senderEmail: record.parsed.email || null,
      senderEmployeeCode: record.parsed.employeeCode || null,
      senderSeatalkId: record.parsed.seatalkId || record.parsed.senderId || null,
    });
    await sendClarificationCard(record, session, clarification);
    return;
  }

  const task = route.task || createNewTask(session, record);
  await processTaskForTask(record, session, task, { skipSheet });
}

async function sendConfirmationResult(session, text) {
  if (!session || !seatalk.isConfigured()) return;
  try {
    await seatalk.sendReply(session.target, {
      tag: "text",
      text: { format: 2, content: text },
    });
  } catch (error) {
    console.error("SeaTalk confirmation reply failed:", error.message);
  }
}

async function sendTaskAssignmentNotification(task, draft) {
  if (!task || !seatalk.isConfigured()) return null;
  const employeeCode = task.picEmployeeCode;
  if (!employeeCode) throw new Error("Không xác định được employee_code của PIC để gửi thông báo giao task.");
  return seatalk.sendSingleChat(employeeCode, buildTaskAssignmentMessage(draft));
}

async function markTaskDone(value, clickRecord) {
  const action = parseConfirmationButtonValue(value);
  if (action?.kind !== "task_done") return { handled: false };
  const result = await handleTaskDone(action.taskId, clickRecord, {
    googleSheets, googleSheetsWriteEnabled, seatalk, updateProcessing,
    findInMemoryTask: findInMemoryTaskBySheetId,
  });
  if (result.messageId) rememberSheetMessage(result.messageId, action.taskId);
  return result;
}

async function acknowledgeTask(value, clickRecord) {
  const action = parseConfirmationButtonValue(value);
  if (!action || action.kind !== "task_ack") return { handled: false, error: "Nút xác nhận nhận task không hợp lệ." };

  const result = await processTaskAcknowledgement(action.taskId, clickRecord, {
    findInMemoryTask: findInMemoryTaskBySheetId,
    googleSheets,
    googleSheetsWriteEnabled,
    seatalk,
    updateProcessing,
  });
  if (result.messageId) rememberSheetMessage(result.messageId, action.taskId);
  return result;
}

async function updateConfirmationCardAfterConfirm(task, draft) {
  if (!task?.confirmationMessageId || !seatalk.isConfigured()) return "";
  try {
    await seatalk.updateInteractiveMessage(
      task.confirmationMessageId,
      buildConfirmedMessage(draft, task.draftId),
    );
    return "";
  } catch (error) {
    console.error("SeaTalk confirmed card update failed:", error.message);
    return error.message;
  }
}

async function confirmTaskInternal(value, clickRecord, pending, session, task) {
  if (!isConfirmationClickAuthorized(clickRecord, task)) {
    return { handled: true, ignored: true };
  }
  if (task.written && task.rowNumber) return { handled: true, alreadyWritten: true };

  const record = findTaskRecord(task.recordId) || clickRecord;
  const draft = draftFromFields(task.fields || {}, task, record);
  const missing = missingRequiredFields(draft);
  if (missing.length) {
    updateProcessing(record, {
      sheet: { status: "missing_required_fields", error: `Chưa ghi Google Sheet vì thiếu field bắt buộc: ${missing.join(", ")}.` },
      confirmation: { status: "needs_revision", error: `Thiếu field: ${missing.join(", ")}.` },
    });
    await sendConfirmationResult(session, `Chưa thể ghi Google Sheet. Vui lòng bổ sung: ${missing.join(", ")}.`);
    return { handled: true, missing };
  }
  if (!googleSheetsWriteEnabled) {
    updateProcessing(record, { sheet: { status: "paused", error: "TASKS_GOOGLE_SHEETS_WRITE_ENABLED đang là false." }, confirmation: { status: "blocked" } });
    await sendConfirmationResult(session, "Đã nhận Confirm nhưng hệ thống đang tắt ghi Google Sheet (TASKS_GOOGLE_SHEETS_WRITE_ENABLED=false).");
    return { handled: true, blocked: true };
  }
  if (!googleSheets.isConfigured()) {
    updateProcessing(record, { sheet: { status: "not_configured", error: "Google Sheets chưa sẵn sàng. Kiểm tra service account và quyền share Sheet." }, confirmation: { status: "blocked" } });
    await sendConfirmationResult(session, "Google Sheets chưa sẵn sàng. Kiểm tra service account và quyền share Sheet.");
    return { handled: true, blocked: true };
  }
  if (!googleSheets.isAuthorized()) {
    updateProcessing(record, { sheet: { status: "auth_required", error: "Google Sheets chưa sẵn sàng. Kiểm tra service account và quyền share Sheet." }, confirmation: { status: "blocked" } });
    await sendConfirmationResult(session, "Google Sheets chưa sẵn sàng. Kiểm tra service account và quyền share Sheet.");
    return { handled: true, blocked: true };
  }

  updateProcessing(record, { sheet: { status: "writing", error: "" }, confirmation: { status: "writing", error: "" } });
  try {
    const result = task.rowNumber
      ? await googleSheets.updateTask(task.rowNumber, { ...draft, id: task.taskId })
      : await googleSheets.appendTask(draft);
    task.rowNumber = result.rowNumber;
    task.taskId = result.taskId;
    task.written = true;
    confirmationDrafts.delete(value);
    let notificationError = "";
    try {
      const notification = await sendTaskAssignmentNotification(task, { ...draft, taskId: result.taskId });
      task.assignmentMessageId = notification?.message_id || null;
      rememberSheetMessage(task.assignmentMessageId, result.taskId);
    } catch (notificationException) {
      notificationError = notificationException.message;
      console.error("SeaTalk PIC notification failed:", notificationError);
    }
    const confirmationCardError = await updateConfirmationCardAfterConfirm(task, draft);
    const confirmationError = [notificationError, confirmationCardError].filter(Boolean).join(" ");
    const confirmationMessageId = task.confirmationMessageId;
    task.confirmationValue = null;
    updateProcessing(record, {
      sheet: { status: "written", rowNumber: result.rowNumber, updatedRange: result.updatedRange },
      extraction: { taskId: result.taskId, updatedAt: draft.updatedAt },
      confirmation: { status: "confirmed", draftId: task.draftId, messageId: confirmationMessageId, error: confirmationError },
    });
    return { handled: true, written: true };
  } catch (error) {
    updateProcessing(record, { sheet: { status: "failed", error: error.message }, confirmation: { status: "failed", error: error.message } });
    await sendConfirmationResult(session, `Ghi Google Sheet thất bại: ${error.message}`);
    return { handled: true, error: error.message };
  }
}

async function confirmTask(value, clickRecord) {
  const pending = confirmationDrafts.get(value);
  if (!pending) return { handled: false, error: "Draft xác nhận không còn tồn tại hoặc đã được thay thế." };
  const session = threadSessions.get(pending.threadKey);
  const task = session?.tasks.get(pending.shortId);
  if (!session || !task || task.draftId !== pending.draftId) {
    return { handled: false, error: "Draft xác nhận không còn tồn tại hoặc đã được thay thế." };
  }
  if (task.confirmPromise) return task.confirmPromise;
  const promise = confirmTaskInternal(value, clickRecord, pending, session, task);
  task.confirmPromise = promise;
  try {
    return await promise;
  } finally {
    if (task.confirmPromise === promise) task.confirmPromise = null;
  }
}

async function updateDraftFieldAndRedrawInternal(action, clickRecord, pending, session, task) {
  if (!isConfirmationClickAuthorized(clickRecord, task)) {
    return { handled: true, ignored: true };
  }
  if (task.written && task.rowNumber) return { handled: true, alreadyWritten: true };

  const record = findTaskRecord(task.recordId) || clickRecord;
  const nextValue = action.kind === "priority"
    ? action.value
    : resolveDeadlineQuickPick(action.value);
  if (!nextValue) return { handled: false, error: "Giá trị cập nhật không hợp lệ." };

  task.fields = {
    ...(task.fields || {}),
    [action.kind === "priority" ? "priority" : "deadline"]: nextValue,
  };
  task.lastActivityAt = new Date().toISOString();
  const draft = draftFromFields(task.fields, task, record);
  await redrawConfirmationCard(record, session, task, draft);
  return { handled: true, updated: true };
}

async function updateDraftFieldAndRedraw(value, clickRecord) {
  const action = parseConfirmationButtonValue(value);
  if (!action || (action.kind !== "priority" && action.kind !== "deadline")) {
    return { handled: false, error: "Nút cập nhật draft không hợp lệ." };
  }

  const confirmationValue = `task:confirm:${action.draftId}`;
  const pending = confirmationDrafts.get(confirmationValue);
  if (!pending) return { handled: false, error: "Draft xác nhận không còn tồn tại hoặc đã được thay thế." };
  const session = threadSessions.get(pending.threadKey);
  const task = session?.tasks.get(pending.shortId);
  if (!session || !task || task.draftId !== pending.draftId) {
    return { handled: false, error: "Draft xác nhận không còn tồn tại hoặc đã được thay thế." };
  }
  if (task.fieldUpdatePromise) return task.fieldUpdatePromise;

  const promise = updateDraftFieldAndRedrawInternal(action, clickRecord, pending, session, task);
  task.fieldUpdatePromise = promise;
  try {
    return await promise;
  } finally {
    if (task.fieldUpdatePromise === promise) task.fieldUpdatePromise = null;
  }
}

function findPendingClarification(clarifyId) {
  for (const session of threadSessions.values()) {
    const clarification = session.pendingClarifications.get(clarifyId);
    if (clarification) return { session, clarification };
  }
  return null;
}

async function handleClarificationInternal(action, clickRecord, session, clarification) {
  if (!isClarificationClickAuthorized(clickRecord, clarification)) {
    return { handled: true, ignored: true };
  }

  const record = findTaskRecord(clarification.recordId);
  if (!record) return { handled: false, error: "Tin nhắn cần chọn task không còn tồn tại." };

  const task = action.kind === "clarify_new"
    ? createNewTask(session, record)
    : session.tasks.get(action.shortId);
  if (!task) return { handled: false, error: "Task được chọn không còn tồn tại trong thread." };

  if (action.kind === "clarify_target" && !isTaskMessageUpdateAuthorized(record, task)) {
    return { handled: true, ignored: true };
  }

  await processTaskForTask(record, session, task);
  return { handled: true, taskShortId: task.shortId };
}

async function handleClarification(value, clickRecord) {
  const action = parseConfirmationButtonValue(value);
  if (!action || (action.kind !== "clarify_new" && action.kind !== "clarify_target")) {
    return { handled: false, error: "Nút chọn task không hợp lệ." };
  }

  const pending = findPendingClarification(action.clarifyId);
  if (!pending) return { handled: false, error: "Lựa chọn task không còn tồn tại hoặc đã được thay thế." };
  const { session, clarification } = pending;
  if (clarification.promise) return clarification.promise;

  const promise = handleClarificationInternal(action, clickRecord, session, clarification);
  clarification.promise = promise;
  try {
    return await promise;
  } finally {
    if (clarification.promise === promise) clarification.promise = null;
    session.pendingClarifications.delete(clarification.clarifyId);
  }
}

function broadcast(data) {
  const packet = `data: ${JSON.stringify(data)}\n\n`;
  for (const response of clients) response.write(packet);
}

function handleStream(request, response, session) {
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
  });
  response.write(`data: ${JSON.stringify({ type: "snapshot", messages, github: githubWatcher.snapshot() })}\n\n`);
  clients.add(response);
  let sessionTimer = null;
  const removeClient = () => {
    clients.delete(response);
    if (sessionTimer) clearInterval(sessionTimer);
  };
  if (!authDisabled) {
    sessionTimer = setInterval(() => {
      if (!sessionManager.isValidSession(session) || !authAllowlist.getRole(session.email)) {
        removeClient();
        if (!response.writableEnded) response.end();
      }
    }, 60_000);
  }
  response.on("close", removeClient);
}

function redirect(response, location, cookies = []) {
  response.writeHead(302, {
    Location: location,
    "Cache-Control": "no-store",
    ...(cookies.length ? { "Set-Cookie": cookies } : {}),
  });
  response.end();
}

function resolveRequestRole(request, response) {
  if (authDisabled) {
    request.auth = { email: "local@dev", role: "owner" };
    request.authSession = null;
    return "owner";
  }
  const cookie = getCookieValue(getHeader(request, "cookie"), SESSION_COOKIE);
  const session = sessionManager.verifyCookie(cookie);
  const role = session ? authAllowlist.getRole(session.email) : null;
  if (!session || !role) {
    if (cookie) response.setHeader("Set-Cookie", sessionManager.clearCookie());
    request.auth = null;
    request.authSession = null;
    return null;
  }
  const renewed = sessionManager.renew(session);
  const activeSession = renewed?.payload || session;
  if (renewed) response.setHeader("Set-Cookie", sessionManager.cookieHeader(renewed.payload));
  request.auth = { email: session.email, role };
  request.authSession = activeSession;
  return role;
}

function hasInvalidOrigin(request) {
  const origin = getHeader(request, "origin");
  return !isSameOrigin(origin, getHeader(request, "host"));
}

function shouldProcessMessage(record) {
  return isBotAddressed(record);
}

async function handleWebhook(request, response, context = tasksBot) {
  if (context.id === "feedback" && !context.enabled) {
    sendJson(response, 503, { ok: false, error: "Bot góp ý chưa được cấu hình." });
    return;
  }
  const report = (status, outcome, eventType = "unknown", details = {}) => {
    const safeEventType = typeof eventType === "string" && /^[a-z_]{1,80}$/.test(eventType) ? eventType : "unknown";
    console.info("SeaTalk webhook:", JSON.stringify({ status, outcome, eventType: safeEventType, ...details }));
  };
  let rawBody;
  try {
    rawBody = await readRequestBody(request);
  } catch (error) {
    report(413, "body_rejected");
    sendJson(response, 413, { ok: false, error: error.message });
    return;
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch {
    report(400, "invalid_json");
    sendJson(response, 400, { ok: false, error: "Body phải là JSON hợp lệ" });
    return;
  }

  if (payload?.event_type !== "event_verification" && !signaturesMatch(rawBody, getHeader(request, "Signature"), context)) {
    report(401, getHeader(request, "Signature") ? "signature_mismatch" : "signature_missing", payload?.event_type);
    sendJson(response, 401, { ok: false, error: "Signature không hợp lệ" });
    return;
  }

  if (payload?.event_type === "event_verification") {
    addMessage(payload, undefined, context);
    report(200, "verification", payload.event_type);
    sendJson(response, 200, payload.event || {});
    return;
  }

  const { record, duplicate } = addMessage(payload, undefined, context);
  if (context.id === "feedback") {
    const processed = shouldProcessFeedback(record);
    report(200, "accepted", payload?.event_type, { duplicate, processed, bot: context.id });
    if (!duplicate && processed) void feedbackFlow.processMessage(record);
    if (!duplicate && record.parsed.kind === "interaction") void feedbackFlow.handleClick(record);
    sendJson(response, 200, { ok: true, received: record.id, deduped: duplicate });
    return;
  }
  report(200, "accepted", payload?.event_type, { duplicate, processed: shouldProcessMessage(record) });
  if (!duplicate && record.parsed.kind === "message" && !shouldProcessMessage(record)) {
    updateProcessing(record, { status: "ignored_no_mention", extraction: { status: "ignored_no_mention" } });
  }
  if (!duplicate && shouldProcessMessage(record)) {
    void processTask(record);
  }
  if (!duplicate && record.parsed.kind === "interaction") {
    const action = parseConfirmationButtonValue(record.parsed.buttonValue);
    if (action?.kind === "message_intent") void noPicFlow.handleClick(action, record);
    if (action?.kind === "confirm") void confirmTask(record.parsed.buttonValue, record);
    if (action?.kind === "task_ack") void acknowledgeTask(record.parsed.buttonValue, record);
    if (action?.kind === "task_done") void markTaskDone(record.parsed.buttonValue, record);
    if (action?.kind === "priority" || action?.kind === "deadline") {
      void updateDraftFieldAndRedraw(record.parsed.buttonValue, record);
    }
    if (action?.kind === "clarify_new" || action?.kind === "clarify_target") {
      void handleClarification(record.parsed.buttonValue, record);
    }
    if (action?.kind === "sheet_update_priority" || action?.kind === "sheet_update_deadline") {
      void updateSheetUpdateDraft(record.parsed.buttonValue, record);
    }
    if (action?.kind === "sheet_update_confirm") {
      void confirmSheetUpdate(record.parsed.buttonValue, record);
    }
  }
  if (
    duplicate &&
    shouldProcessMessage(record) &&
    record.processing?.sheet?.status === "failed" &&
    googleSheetsWriteEnabled
  ) {
    void processTask(record);
  }
  sendJson(response, 200, { ok: true, received: record.id, deduped: duplicate });
}

async function serveStatic(pathname, response, authenticated = false) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const filePath = normalize(join(publicDir, requested));

  if (!filePath.startsWith(publicDir + sep) || !existsSync(filePath) || !statSync(filePath).isFile()) {
    sendJson(response, 404, { ok: false, error: "Không tìm thấy trang" });
    return;
  }

  response.writeHead(200, {
    "Content-Type": mimeTypes[extname(filePath)] || "application/octet-stream",
    "Cache-Control": authenticated ? "no-store" : "no-cache",
  });
  createReadStream(filePath).pipe(response);
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
  const { pathname } = url;

  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return;
  }

  if (pathname === "/auth/google" || pathname === "/api/google/disconnect") {
    sendJson(response, 404, { ok: false, error: "Không tìm thấy trang" });
    return;
  }

  const webhookPath = ["/callback", "/seatalk/callback", "/webhook/seatalk", "/feedback/callback", "/webhook/seatalk-feedback", "/webhook/github"].includes(pathname);
  if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method) && !webhookPath && hasInvalidOrigin(request)) {
    sendJson(response, 403, { ok: false, error: "Bạn không có quyền thực hiện thao tác này" });
    return;
  }

  const publicRequest = authorizeRequest({ method: request.method, pathname, accept: getHeader(request, "accept") }) === "allow";
  let role = null;
  if (!publicRequest) {
    role = resolveRequestRole(request, response);
    const decision = authorizeRequest({
      method: request.method,
      pathname,
      accept: getHeader(request, "accept"),
      role,
      authDisabled,
    });
    if (decision === "redirect-login") {
      redirect(response, "/login");
      return;
    }
    if (decision === "unauthorized") {
      sendJson(response, 401, { ok: false, error: "Chưa đăng nhập" });
      return;
    }
    if (decision === "forbidden") {
      sendJson(response, 403, { ok: false, error: "Bạn không có quyền thực hiện thao tác này" });
      return;
    }
  }

  if (request.method === "GET" && pathname === "/healthz") {
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === "GET" && (pathname === "/login" || pathname === "/login.html")) {
    if (authDisabled) {
      redirect(response, "/");
      return;
    }
    await serveStatic("/login.html", response);
    return;
  }

  if (request.method === "GET" && pathname === "/auth/login") {
    const canonical = canonicalLoginRedirect(getHeader(request, "host"), googleOAuthRedirectUri);
    if (canonical) {
      redirect(response, canonical);
      return;
    }
    const result = googleLogin.startLogin();
    redirect(response, result.location, result.cookies);
    return;
  }

  if (request.method === "GET" && pathname === "/auth/google/callback") {
    const result = await googleLogin.handleCallback({ url, cookieHeader: getHeader(request, "cookie") });
    redirect(response, result.location, result.cookies);
    return;
  }

  if (request.method === "POST" && pathname === "/auth/logout") {
    response.setHeader("Set-Cookie", sessionManager.clearCookie());
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === "GET" && pathname === "/api/me") {
    sendJson(response, 200, {
      ok: true,
      email: request.auth.email,
      role: request.auth.role,
      ...(authDisabled ? { authDisabled: true } : {}),
    });
    return;
  }

  if (request.method === "GET" && pathname === "/api/feedback/google/status") {
    sendJson(response, 200, {
      ...feedbackBot.sheets.getStatus(), writeEnabled: feedbackBot.writeEnabled,
      botEnabled: feedbackBot.enabled, sheetAccess: await feedbackBot.sheets.checkSheetAccess(),
    });
    return;
  }

  if (request.method === "GET" && pathname === "/api/google/status") {
    sendJson(response, 200, {
      ...googleSheets.getStatus(),
      writeEnabled: googleSheetsWriteEnabled,
      sheetAccess: await googleSheets.checkSheetAccess(),
    });
    return;
  }

  if (request.method === "GET" && pathname === "/api/health") {
    sendJson(response, 200, {
      ok: true,
      messages: messages.length,
      feedback: {
        enabled: feedbackBot.enabled, signatureCheck: Boolean(feedbackBot.signingSecret),
        seatalkConfigured: feedbackBot.seatalk.isConfigured(), extractor: feedbackBot.extractor.provider,
        extractionConfigured: feedbackBot.extractor.configured,
        googleSheetsWriteEnabled: feedbackBot.writeEnabled, googleSheetsConfigured: feedbackBot.sheets.isConfigured(),
        googleSheetsAuthorized: feedbackBot.sheets.isAuthorized(), googleServiceAccountEmail: feedbackBot.sheets.getStatus().accountEmail,
      },
      signatureCheck: Boolean(signingSecret),
      chatflowConfigured: Boolean(chatflowUrl && chatflowToken),
      taskExtractor: taskExtractor.provider,
      taskExtractionConfigured: taskExtractor.configured,
      seatalkConfigured: seatalk.isConfigured(),
      googleSheetsWriteEnabled,
      googleSheetsConfigured: googleSheets.isConfigured(),
      googleSheetsAuthorized: googleSheets.isAuthorized(),
      googleServiceAccountEmail: googleSheets.getStatus().accountEmail,
    });
    return;
  }

  if (request.method === "GET" && pathname === "/api/messages") {
    sendJson(response, 200, { messages });
    return;
  }

  if (request.method === "DELETE" && pathname === "/api/messages") {
    messages.length = 0;
    broadcast({ type: "clear" });
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === "GET" && pathname === "/api/stream") {
    handleStream(request, response, request.authSession);
    return;
  }

  if (request.method === "POST" && ["/callback", "/seatalk/callback", "/webhook/seatalk"].includes(pathname)) {
    await handleWebhook(request, response);
    return;
  }

  if (request.method === "POST" && ["/feedback/callback", "/webhook/seatalk-feedback"].includes(pathname)) {
    await handleWebhook(request, response, feedbackBot);
    return;
  }

  if (request.method === "POST" && pathname === "/webhook/github") {
    let rawBody;
    try {
      rawBody = await readRequestBody(request);
    } catch (error) {
      sendJson(response, 413, { ok: false, error: error.message });
      return;
    }
    await Promise.all([githubRegistry.ensureLoaded?.(), githubSettings.ensureLoaded()]);
    const result = githubWatcher.handleDelivery({ headers: request.headers, rawBody });
    sendJson(response, result.statusCode, result.body);
    return;
  }

  if (request.method === "GET" && pathname === "/api/github") {
    await githubSettings.ensureLoaded();
    sendJson(response, 200, { ok: true, ...githubWatcher.snapshot(), ...githubSettings.status({ owner: authDisabled || role === "owner" }) });
    return;
  }

  if (request.method === "PUT" && pathname === "/api/github/settings") {
    let body;
    try {
      body = JSON.parse((await readRequestBody(request)).toString("utf8"));
    } catch {
      sendJson(response, 400, { ok: false, error: "Body phải là JSON hợp lệ" });
      return;
    }
    const result = await githubSettings.save(body?.groupId, { updatedBy: request.auth?.email || "" });
    githubWatcher.publishRepos();
    sendJson(response, result.ok ? 200 : result.status, result);
    return;
  }

  if ((request.method === "POST" || request.method === "DELETE") && pathname === "/api/github/repos") {
    let body;
    try {
      body = JSON.parse((await readRequestBody(request)).toString("utf8") || "{}");
    } catch {
      sendJson(response, 400, { ok: false, error: "Body phải là JSON hợp lệ" });
      return;
    }
    const result = request.method === "POST"
      ? await githubWatcher.addRepo(body?.repo, { addedBy: request.auth?.email || "" })
      : await githubWatcher.removeRepo(body?.repo);
    sendJson(response, result.ok ? 200 : result.status, result.ok
      ? { ok: true, repo: result.repo, sheetWriteSucceeded: result.sheetWriteSucceeded ?? null }
      : { ok: false, error: result.error, sheetWriteSucceeded: result.sheetWriteSucceeded ?? null });
    return;
  }

  if (request.method === "POST" && pathname === "/api/github/test-alert") {
    const result = await githubWatcher.sendTestAlert({ requestedBy: request.auth?.email || "" });
    sendJson(response, result.ok ? 200 : result.status, result.ok ? { ok: true, alertForm: result.alertForm, requestedBy: result.requestedBy } : { ok: false, error: result.error });
    return;
  }

  if (request.method === "POST" && pathname === "/api/feedback/test-message") {
    const { record } = addMessage({
      event_id: `feedback-demo-${Date.now()}`, event_type: "message_from_bot_subscriber",
      event: { email: "demo@example.com", employee_code: "demo.user", message: { tag: "text", text: { content: "Góp ý: cải thiện giao diện công cụ." } } },
    }, undefined, feedbackBot);
    await feedbackFlow.processMessage(record, { skipSheet: true });
    sendJson(response, 200, { ok: true, message: record });
    return;
  }

  if (request.method === "POST" && pathname === "/api/test-message") {
    const { record } = addMessage({
      event_id: `demo-${Date.now()}`,
      event_type: "message_from_bot_subscriber",
      timestamp: Math.floor(Date.now() / 1000),
      app_id: "demo-app",
      event: {
        employee_code: "demo.user",
        message: { tag: "text", text: { content: "Đây là một tin nhắn SeaTalk mẫu." } },
      },
    });
    if (record.parsed.kind === "message") void processTask(record, { skipSheet: true });
    sendJson(response, 200, { ok: true, message: record });
    return;
  }

  if (request.method === "GET") {
    await serveStatic(pathname, response, Boolean(request.auth));
    return;
  }

  sendJson(response, 405, { ok: false, error: "Method không được hỗ trợ" });
});

let shuttingDown = false;
server.listen(port, host, async () => {
  console.log(`[Craftland] Duck SeaTalk inbox: http://localhost:${port}`);
  console.log(`Server bind: ${host}:${port}`);
  console.log(`Webhook callback: http://localhost:${port}/callback`);
  if (signingSecret) console.log("SeaTalk signature verification: enabled");
  if (process.env.GITHUB_WEBHOOK_SECRET) console.log(`GitHub webhook: http://localhost:${port}/webhook/github`);
  await Promise.all([githubRegistry.ensureLoaded?.(), githubSettings.ensureLoaded()]);
  githubWatcher.publishRepos();
  if (!shuttingDown) githubPoller.start();
});

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

function shutdown() {
  shuttingDown = true;
  githubPoller.stop();
  githubWatcher.stop();
  server.close(() => process.exit(0));
}

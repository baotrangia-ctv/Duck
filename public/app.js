const TABS = ["tasks", "feedback", "github"];
const state = { messages: [], google: { tasks: null, feedback: null }, github: null, user: null, tab: "tasks" };
const $ = (selector) => document.querySelector(selector);

function tabFromLocation() {
  const hash = window.location.hash.slice(1);
  if (TABS.includes(hash)) return hash;
  try {
    const remembered = localStorage.getItem("inbox-tab");
    return TABS.includes(remembered) ? remembered : "tasks";
  } catch { return "tasks"; }
}

function visibleMessages() {
  return state.messages.filter((message) => (message.bot || "tasks") === state.tab);
}

function selectTab(tab) {
  state.tab = TABS.includes(tab) ? tab : "tasks";
  try { localStorage.setItem("inbox-tab", state.tab); } catch { /* Storage may be disabled. */ }
  for (const button of document.querySelectorAll("[data-bot]")) {
    const selected = button.dataset.bot === state.tab;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  const github = state.tab === "github";
  $("#botPanel").hidden = github;
  $("#githubPanel").hidden = !github;
  if (github) {
    renderGithub();
    return;
  }
  const feedback = state.tab === "feedback";
  const path = feedback ? "/feedback/callback" : "/callback";
  $("#botPanel").setAttribute("aria-labelledby", feedback ? "feedbackTab" : "tasksTab");
  $("#botHeading").textContent = feedback ? "Thu thập góp ý" : "Giao việc";
  $("#callbackPath").textContent = path;
  $("#webhookUrl").textContent = `${window.location.origin}${path}`;
  $("#recordCountLabel").textContent = feedback ? "góp ý đang hiển thị" : "task đang hiển thị";
  $("#setupTitle").textContent = feedback ? "Kết nối bot góp ý" : "Kết nối bot giao việc";
  $("#setupText").textContent = feedback ? "Dùng app SeaTalk riêng cho góp ý. Bot nhận tin nhắn riêng và lượt nhắc tên trong nhóm; không xử lý trả lời trong luồng." : "Dùng app SeaTalk của bot giao việc.";
  render();
  renderGoogleStatus();
}

for (const button of document.querySelectorAll("[data-bot]")) {
  button.addEventListener("click", () => { window.location.hash = button.dataset.bot; selectTab(button.dataset.bot); });
  button.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const index = TABS.indexOf(state.tab);
    const step = event.key === "ArrowLeft" ? TABS.length - 1 : 1;
    const tab = event.key === "Home" ? TABS[0] : event.key === "End" ? TABS.at(-1) : TABS[(index + step) % TABS.length];
    window.location.hash = tab;
    selectTab(tab);
    $(`#${tab}Tab`).focus();
  });
}
window.addEventListener("hashchange", () => selectTab(tabFromLocation()));

async function apiFetch(input, options) {
  const response = await fetch(input, options);
  if (response.status === 401) window.location.assign("/login");
  return response;
}

function applyUser(user) {
  state.user = user;
  const sessionPanel = $("#sessionPanel");
  const authDisabled = Boolean(user?.authDisabled);
  sessionPanel.hidden = !user;
  $("#authDisabledBanner").hidden = !authDisabled;
  $("#logoutButton").hidden = authDisabled;
  if (user) {
    const roleLabel = user.role === "owner" ? "Chủ sở hữu" : "Người xem";
    $("#userIdentity").textContent = authDisabled ? "local@dev (không cần đăng nhập)" : `${user.email} · ${roleLabel}`;
  }
  const owner = user?.role === "owner";
  $("#clearButton").hidden = !owner;
  $("#testButton").hidden = !owner;
  $("#githubRepoForm").hidden = !owner;
  $("#githubTestButton").hidden = !owner;
  $("#githubGroupForm").hidden = !owner;
  renderGithub();
}

function formatTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Không rõ thời gian";
  return new Intl.DateTimeFormat("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(date);
}

function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
}

function initials(value) {
  return String(value || "ST").split(/[.\s@_-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "ST";
}

function processingMarkup(result, bot = "tasks", compact = false) {
  if (!result) return "";
  const extraction = result.extraction || {};
  const sheet = result.sheet || {};
  const confirmation = result.confirmation || {};
  const extractionLabels = { ignored_no_mention: "Bỏ qua: chưa nhắc bot", intent: "Phân loại yêu cầu", processing: "Đang trích xuất", extracted: "Đã trích xuất", empty: "Thiếu nội dung", queued: "Đang xếp hàng", extracting: "Đang trích xuất", rules: "Rule fallback", complete: "Đã trích xuất", failed: "Lỗi" };
  const sheetLabels = { queued: "Chờ ghi", awaiting_confirmation: "Chờ Confirm", writing: "Đang ghi", written: "Đã ghi vào Sheet", skipped: "Bỏ qua khi test", paused: "Tạm thời bỏ qua", missing_required_fields: "Thiếu field bắt buộc", not_configured: "Chưa cấu hình", auth_required: "Cần cấp quyền Sheet", failed: "Ghi lỗi", not_attempted: "Chưa ghi" };
  const confirmationLabels = { intent_replied: "Đã trả lời yêu cầu", skipped: "Không gửi khi thử", queued: "Đang chuẩn bị", sending: "Đang gửi card", sent: "Đã gửi card Confirm", sent_text_fallback: "Đã gửi text trong thread", confirmed: "Đã Confirm", needs_revision: "Cần bổ sung field", blocked: "Chưa thể ghi", not_configured: "Chưa cấu hình outbound", failed: "Gửi card lỗi", not_attempted: "Không gửi khi test" };
  const extractionStatus = extraction.status || "queued";
  const sheetStatus = sheet.status || "queued";
  const value = (field) => field ? escapeHtml(field) : "—";
  const error = extraction.error || sheet.error || confirmation.error;
  const duplicateNote = bot === "feedback" && sheet.duplicateOf?.length ? `<p>${escapeHtml(`Có thể trùng với No ${sheet.duplicateOf.join(", ")}`)}</p>` : "";
  if (compact) return `<div class="processing-summary">${escapeHtml(sheetLabels[sheetStatus] || sheetStatus)}<br>${escapeHtml(confirmationLabels[confirmation.status] || confirmation.status || "—")}${duplicateNote}${error ? `<p class="task-error">${escapeHtml(error)}</p>` : ""}</div>`;
  const feedbackFields = bot === "feedback" ? `<div class="task-fields">
    ${[["NO", extraction.no], ["NAME", extraction.name], ["CATEGORY", extraction.category], ["CREATED AT", extraction.createdAt], ["DESCRIPTION", extraction.description], ["REFERENCE", extraction.references?.join("\n") || "N/A"], ["TYPE", extraction.type], ["PRIORITY", "P2"], ["STATUS", "OPEN"]].map(([label, field]) => `<div><span>${label}</span><strong>${value(field)}</strong></div>`).join("")}
  </div>` : "";
  return `<div class="task-result ${escapeHtml(extractionStatus)}">
    <div class="task-result-head"><span class="task-label">${bot === "feedback" ? "TRÍCH XUẤT GÓP Ý" : "TASK EXTRACTION"} · ${escapeHtml(extraction.provider || "AI")}</span><span>${escapeHtml(extractionLabels[extractionStatus] || extractionStatus)}</span></div>
    ${feedbackFields || `<div class="task-fields">
      <div><span>ID</span><strong>${value(extraction.taskId)}</strong></div>
      <div><span>STATUS</span><strong>${value(extraction.taskStatus || "TODO")}</strong></div>
      <div><span>PIC</span><strong>${value(extraction.pic)}</strong></div>
      <div><span>CREATOR</span><strong>${value(extraction.creator)}</strong></div>
      <div><span>DEADLINE</span><strong>${value(extraction.deadline)}</strong></div>
      <div><span>PRIORITY</span><strong class="priority-value">${value(extraction.priority)}</strong></div>
      <div class="task-content-field"><span>NỘI DUNG CÔNG VIỆC</span><strong>${value(extraction.taskContent)}</strong></div>
    </div>`}
    ${bot === "feedback" ? "" : `<div class="sheet-status">CreatedAt: <b>${value(extraction.createdAt)}</b> · UpdatedAt: <b>${value(extraction.updatedAt)}</b></div>`}
    <div class="sheet-status">Google Sheet: <b>${escapeHtml(sheetLabels[sheetStatus] || sheetStatus)}</b>${sheet.rowNumber ? ` · dòng ${escapeHtml(sheet.rowNumber)}` : ""}</div>
    ${result.confirmation ? `<div class="sheet-status">SeaTalk: <b>${escapeHtml(confirmationLabels[result.confirmation.status] || result.confirmation.status || "—")}</b></div>` : ""}
    ${duplicateNote}
    ${error ? `<p class="task-error">${escapeHtml(error)}</p>` : ""}
  </div>`;
}

function renderExtractedTasks() {
  const table = $("#tasksTable");
  const body = $("#tasksTableBody");
  const empty = $("#tasksEmpty");
  const extracted = visibleMessages().filter((item) => item.parsed?.kind === "message" && item.processing?.extraction?.status === "complete");

  const feedback = state.tab === "feedback";
  const feedbackRecords = visibleMessages().filter((item) => item.parsed?.kind === "message" && item.processing?.extraction?.status === "extracted");
  const records = feedback ? feedbackRecords : extracted;
  $("#feedbackTable").hidden = !feedback || !records.length;
  table.hidden = feedback;
  $("#extractedTaskCount").textContent = records.length;
  $("#feedbackTableBody").innerHTML = feedbackRecords.map((item) => {
    const e = item.processing.extraction;
    return `<tr>${[e.no, e.name, e.category, e.createdAt, e.description, e.references?.join("\n") || "N/A", e.type, "P2", "OPEN"].map((field) => `<td>${escapeHtml(field || "—")}</td>`).join("")}<td>${processingMarkup(item.processing, "feedback", true)}</td></tr>`;
  }).join("");
  table.style.display = extracted.length ? "table" : "none";
  empty.style.display = records.length ? "none" : "grid";
  body.innerHTML = extracted.map((item) => {
    const extraction = item.processing.extraction;
    const source = extraction.source || extraction.provider || "rules";
    return `<tr>
      <td>${escapeHtml(extraction.taskId || "—")}</td>
      <td>${escapeHtml(extraction.task || extraction.taskContent || "—")}<span class="task-table-source">${escapeHtml(source)}</span></td>
      <td>${escapeHtml(extraction.pic || "—")}</td>
      <td>${escapeHtml(extraction.creator || "—")}</td>
      <td>${escapeHtml(extraction.deadline || "—")}</td>
      <td class="priority-cell">${escapeHtml(extraction.priority || "—")}</td>
      <td>${escapeHtml(extraction.taskStatus || "TODO")}</td>
      <td>${escapeHtml(formatDate(extraction.createdAt) || "—")}</td>
      <td>${escapeHtml(formatDate(extraction.updatedAt) || "—")}</td>
    </tr>`;
  }).join("");
}

function render() {
  const feed = $("#feed");
  const messages = visibleMessages();
  $("#messageCount").textContent = messages.length;
  const latest = messages[0];
  $("#lastEvent").textContent = latest?.parsed?.eventType || "Chưa có";
  $("#lastEventTime").textContent = latest ? `Nhận lúc ${formatDate(latest.receivedAt)}` : "Đang chờ callback";
  $("#emptyState").style.display = messages.length ? "none" : "grid";
  renderExtractedTasks();

  for (const item of [...feed.querySelectorAll(".message-item")]) item.remove();
  for (const item of messages) {
    const isSystem = item.parsed?.kind !== "message";
    const article = document.createElement("article");
    article.className = `message-item${isSystem ? " system" : ""}`;
    article.innerHTML = `
      <div class="message-avatar" aria-hidden="true">${escapeHtml(initials(item.parsed?.sender))}</div>
      <div>
        <div class="message-meta">
          <span class="message-sender">${escapeHtml(item.parsed?.sender || "SeaTalk")}</span>
          <span class="message-type">${escapeHtml(item.parsed?.eventType || "event")}</span>
        </div>
        <p class="message-text">${escapeHtml(item.parsed?.title || "Sự kiện không có nội dung")}</p>
      </div>
      <time class="message-time" datetime="${escapeHtml(item.receivedAt)}">${escapeHtml(formatTime(item.receivedAt))}</time>
      ${processingMarkup(item.processing, state.tab)}
      <details class="raw-details">
        <summary>Xem payload gốc</summary>
        <pre>${escapeHtml(JSON.stringify(item.payload, null, 2))}</pre>
      </details>`;
    feed.append(article);
  }
}

const githubTypeLabels = { PR_OPENED: "PR mới", PR_REOPENED: "PR mở lại", PR_UPDATED: "Commit mới" };
const githubStatusLabels = { accepted: "Đã nhận", ignored: "Bỏ qua", ping: "Ping" };
const githubReasonLabels = { unhandled_event: "event không theo dõi", unhandled_action: "action không theo dõi", missing_pull_request: "thiếu thông tin PR" };
const githubAlertLabels = { none: "—", ignored: "Bỏ qua", queued: "Đang chờ", sending: "Đang gửi", sent: "Đã gửi", failed: "Gửi lỗi", given_up: "Bỏ qua sau nhiều lần gửi lỗi", duplicate: "Trùng, không gửi lại", not_configured: "Chưa cấu hình" };

function githubEventLabel(item) {
  if (item.alertType) return (githubTypeLabels[item.alertType] || item.alertType) + (item.draft && ["PR_OPENED", "PR_REOPENED"].includes(item.alertType) ? " (draft)" : "");
  const action = item.action ? ` · ${item.action}` : "";
  const reason = githubReasonLabels[item.reason] ? ` (${githubReasonLabels[item.reason]})` : "";
  return `${githubStatusLabels[item.status] || item.status || item.event}${action}${reason}`;
}

function safeGithubUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return url.origin === "https://github.com" && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
}

function githubEventDetails(item) {
  const link = (label, url) => {
    const safe = safeGithubUrl(url);
    return safe ? `<a href="${escapeHtml(safe)}" target="_blank" rel="noreferrer">${escapeHtml(label)}</a>` : escapeHtml(label);
  };
  const validSha = (sha) => /^[a-f0-9]{7,64}$/i.test(sha || "");
  const validRepo = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(item.repo || "");
  let html = escapeHtml(githubEventLabel(item));
  if (item.alertType === "PR_UPDATED") {
    const commits = Array.isArray(item.commitDetails) ? item.commitDetails : [];
    if (commits.length) {
      const total = Math.max(commits.length, Number.isSafeInteger(item.commitTotal) ? item.commitTotal : 0);
      html = escapeHtml(`${total} commit mới${item.forcePush ? " · force push" : ""}`);
      for (const commit of commits.slice(0, 3)) {
        const sha = String(commit.sha || "");
        const label = sha.slice(0, 7);
        const shaHtml = validRepo && validSha(sha) ? link(label, `https://github.com/${item.repo}/commit/${sha}`) : escapeHtml(label);
        html += `<span class="github-commit">${shaHtml} — ${escapeHtml(String(commit.message || "").split(/\r?\n/)[0])}</span>`;
      }
      if (total > Math.min(3, commits.length)) html += `<span class="github-commit">… và ${total - Math.min(3, commits.length)} commit khác</span>`;
    } else {
      const label = `Commit mới (${String(item.beforeSha || "?").slice(0, 7)} → ${String(item.headSha || "?").slice(0, 7)})`;
      html = validRepo && validSha(item.beforeSha) && validSha(item.headSha)
        ? link(label, `https://github.com/${item.repo}/compare/${item.beforeSha}...${item.headSha}`) : escapeHtml(label);
      if (item.forcePush) html += " · force push";
    }
  }
  return `${html}<span class="github-repo-meta">${item.source === "poll" ? "polling" : "webhook"}</span>`;
}

function renderGithub() {
  const github = state.github || {};
  const repos = Array.isArray(github.repos) ? github.repos : [];
  const events = Array.isArray(github.events) ? github.events : [];
  const owner = state.user?.role === "owner";
  $("#githubWebhookUrl").textContent = `${window.location.origin}/webhook/github`;
  $("#githubRepoCount").textContent = `${repos.length} REPO`;
  $("#githubRepoEmpty").style.display = repos.length ? "none" : "grid";
  $("#githubRepoList").innerHTML = repos.map((entry) => {
    const seen = entry.lastDeliveryAt ? `Webhook gần nhất: ${formatDate(entry.lastDeliveryAt)}` : "Chưa nhận webhook từ repo này";
    const details = [];
    if (github.webhookConfigured) details.push(seen);
    if (entry.addedBy) details.push(`thêm bởi ${entry.addedBy}`);
    if (entry.fromConfig) details.push("từ cấu hình");
    if (github.pollingConfigured) {
      details.push(`Lần poll gần nhất: ${entry.lastPollAt ? formatDate(entry.lastPollAt) : "chưa có"}`);
      if (!entry.initialized) details.push("Đang tạo baseline");
      if (entry.truncated) details.push("Danh sách PR đã rút gọn");
      if (entry.lastError) details.push(entry.lastError);
      if (entry.stateWarning) details.push(entry.stateWarning);
    }
    return `<li><div><span class="github-repo-name">${escapeHtml(entry.repo)}</span><span class="github-repo-meta">${escapeHtml(details.join(" · "))}</span></div>${owner && !entry.fromConfig ? `<button class="ghost-button" type="button" data-repo="${escapeHtml(entry.repo)}">Gỡ</button>` : ""}</li>`;
  }).join("");
  const checks = [
    [github.webhookConfigured || github.pollingConfigured, `Chế độ: ${[github.webhookConfigured ? "webhook" : "", github.pollingConfigured ? "polling" : ""].filter(Boolean).join(" + ")}`, "Chưa bật chế độ: cần GITHUB_TOKEN hoặc GITHUB_WEBHOOK_SECRET."],
    [github.groupConfigured, "Group SeaTalk nhận alert đã cấu hình", "Chưa cấu hình Group ID (nhập ở dashboard hoặc GITHUB_ALERT_SEATALK_GROUP_ID)"],
    [github.seatalkConfigured, "Bot SeaTalk GitHub PR riêng đã cấu hình", "Thiếu cấu hình bot GitHub PR: GITHUB_SEATALK_APP_ID/GITHUB_SEATALK_APP_SECRET hoặc GITHUB_SEATALK_ACCESS_TOKEN."],
  ];
  $("#githubWebhookSetup").hidden = false;
  $("#githubWebhookBadge").textContent = github.webhookConfigured ? "Đang bật" : "Chưa bật";
  $("#githubPollingBadge").textContent = github.pollingConfigured ? "Đang bật" : "Chưa bật";
  $("#githubWebhookAddress").hidden = false;
  $("#githubPollingSetup").hidden = false;
  const pollStatus = github.polling?.error || "";
  const nextPoll = github.polling?.nextPollAt ? `Lần poll tiếp theo: ${formatDate(github.polling.nextPollAt)}` : "";
  $("#githubStatusList").innerHTML = checks.map(([ok, good, bad]) => `<li data-ok="${ok ? "true" : "false"}">${ok ? "✓" : "!"} ${escapeHtml(ok ? good : bad)}</li>`).join("")
    + (github.polling?.budgetWarning ? `<li data-ok="false">! ${escapeHtml(github.polling.budgetWarning)}</li>` : "")
    + (github.alertWarning ? `<li data-ok="false">! ${escapeHtml(github.alertWarning)}</li>` : "")
    + (nextPoll ? `<li>${escapeHtml(nextPoll)}</li>` : "")
    + (pollStatus ? `<li data-ok="false">! ${escapeHtml(pollStatus)}</li>` : "")
    + `<li>${escapeHtml(github.registryStorage || "file local")}</li>`
    + (github.groupSource ? `<li>${escapeHtml(github.groupSource)}</li>` : "")
    + (github.settingsError ? `<li data-ok="false">! ${escapeHtml(github.settingsError)}</li>` : "")
    + (github.registryWarning ? `<li data-ok="false">! ${escapeHtml(github.registryWarning)}</li>` : "")
    + (github.registryError ? `<li data-ok="false">! ${escapeHtml(github.registryError)}</li>` : "");
  $("#githubGroupValue").textContent = owner ? github.groupId || "Chưa cấu hình" : "";
  $("#githubStatusIcon").textContent = checks.every(([ok]) => ok) && !github.registryError && !github.registryWarning && !github.settingsError && !pollStatus ? "✓" : "!";
  $("#githubEventEmpty").style.display = events.length ? "none" : "grid";
  $("#githubEventTable").style.display = events.length ? "table" : "none";
  $("#githubEventBody").innerHTML = events.map((item) => {
    const url = safeGithubUrl(item.url);
    const pr = item.number ? `#${item.number}${item.title ? ` ${item.title}` : ""}` : "—";
    const prCell = url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${escapeHtml(pr)}</a>` : escapeHtml(pr);
    const error = item.alertError ? `<span class="github-alert-error">${escapeHtml(item.alertError)}</span>` : "";
    const attempts = item.attempts ? `<span class="github-repo-meta">${escapeHtml(`${item.attempts} lần thử · ${formatDate(item.lastAttemptAt)}`)}</span>` : "";
    const form = item.alertForm ? `<span class="github-repo-meta">${item.alertForm === "fallback" ? "Không có nút (fallback)" : "Có nút mở liên kết"}</span>` : "";
    return `<tr><td>${escapeHtml(formatDate(item.receivedAt))}</td><td>${escapeHtml(item.repo || "—")}</td><td>${prCell}</td><td class="github-event-details">${githubEventDetails(item)}</td><td>${escapeHtml(githubAlertLabels[item.alertStatus] || item.alertStatus || "—")}${attempts}${form}${error}</td></tr>`;
  }).join("");
}

function applyGithub(github) {
  if (!github || typeof github !== "object") {
    state.github = null;
  } else {
    state.github = { ...github, events: Array.isArray(github.events) ? github.events : state.github?.events || [] };
  }
  renderGithub();
}

async function loadGithub() {
  try {
    const response = await apiFetch("/api/github");
    if (!response.ok) throw new Error("Không tải được trạng thái GitHub");
    applyGithub(await response.json());
  } catch { applyGithub(null); }
}

function setGithubMessage(text, error = false) {
  const message = $("#githubRepoMessage");
  message.textContent = text;
  message.dataset.state = error ? "error" : "ok";
}

async function sendGithubRequest(method, path, body) {
  const response = await apiFetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) throw new Error(data.error || "Thao tác thất bại.");
  return data;
}

function setConnection(stateName, label) {
  const status = $("#connectionState");
  status.dataset.state = stateName;
  $("#connectionLabel").textContent = label;
  $("#footerStatus").textContent = stateName === "online" ? "Realtime connected" : "Đang thử kết nối";
}

function applySnapshot(messages) {
  state.messages = Array.isArray(messages) ? messages : [];
  render();
}

function renderGoogleStatus() {
  const status = state.google[state.tab] || {};
  $("#writeStatus").textContent = status.writeEnabled ? "Ghi Sheet đang bật; chỉ ghi sau khi xác nhận." : "Ghi Sheet đang tạm dừng.";
  const title = $("#googleStatusTitle");
  const text = $("#googleStatusText");
  const icon = $("#googleStatusIcon");
  const pill = $("#sheetsModePill");
  if (!title || !text) return;

  if (!status.configured || (state.tab === "feedback" && status.botEnabled === false)) {
    title.textContent = "Chưa cấu hình";
    text.textContent = state.tab === "feedback" ? "Chưa cấu hình bot góp ý hoặc Sheet riêng. Hoàn tất cấu hình trước khi sử dụng." : "Chưa cấu hình service account.";
    icon.textContent = "!";
    if (pill) pill.textContent = "GOOGLE SHEETS · CHƯA CẤU HÌNH";
    return;
  }

  if (status.authorized && status.sheetAccess) {
    title.textContent = "Đã truy cập được Google Sheet";
    text.textContent = `Đã truy cập được Google Sheet bằng ${status.accountEmail}.`;
    icon.textContent = "✓";
    if (pill) pill.textContent = "GOOGLE SHEETS · ĐÃ CẤP QUYỀN";
    return;
  }

  title.textContent = "Chưa truy cập được Google Sheet";
  text.textContent = `Chưa truy cập được Google Sheet. Hãy share Sheet cho ${status.accountEmail} với quyền Editor.`;
  icon.textContent = "!";
  if (pill) pill.textContent = "GOOGLE SHEETS · CẦN CẤP QUYỀN";
}

async function loadGoogleStatus() {
  await Promise.all(["tasks", "feedback"].map(async (bot) => {
    try {
      const response = await apiFetch(bot === "feedback" ? "/api/feedback/google/status" : "/api/google/status");
      if (!response.ok) throw new Error("Không tải được trạng thái Google Sheet");
      state.google[bot] = await response.json();
    } catch { state.google[bot] = null; }
  }));
  renderGoogleStatus();
}

async function loadMessages() {
  const response = await apiFetch("/api/messages");
  if (!response.ok) throw new Error("Unable to load dashboard messages");
  const data = await response.json();
  applySnapshot(data.messages);
}

function connectStream() {
  const stream = new EventSource("/api/stream");
  stream.onopen = () => setConnection("online", "Đang lắng nghe");
  stream.onmessage = (event) => {
    const payload = JSON.parse(event.data);
    if (payload.type === "snapshot") {
      applySnapshot(payload.messages);
      if (payload.github) applyGithub(payload.github);
    }
    if (payload.type === "github_status") applyGithub({ ...payload.github, events: state.github?.events || [] });
    if (payload.type === "github_event" && state.github) {
      state.github.events = [payload.event, ...(state.github.events || []).filter((item) => item.id !== payload.event.id)].slice(0, 100);
      renderGithub();
    }
    if (payload.type === "github_event_update" && state.github) {
      state.github.events = (state.github.events || []).map((item) => item.id === payload.id ? payload.event : item);
      renderGithub();
    }
    if (payload.type === "message") {
      const counts = new Map();
      state.messages = [payload.message, ...state.messages].filter((message) => {
        const bot = message.bot || "tasks";
        const count = (counts.get(bot) || 0) + 1;
        counts.set(bot, count);
        return count <= 100;
      });
      render();
    }
    if (payload.type === "processing") {
      const item = state.messages.find((message) => message.id === payload.id && (message.bot || "tasks") === (payload.bot || "tasks"));
      if (item) { item.processing = payload.processing; render(); }
    }
    if (payload.type === "clear") applySnapshot([]);
  };
  stream.onerror = () => {
    setConnection("offline", "Mất kết nối · đang thử lại");
    void apiFetch("/api/me").then(async (response) => {
      if (response.status === 401) return;
      if (!response.ok) {
        stream.close();
        setTimeout(connectStream, 2500);
        return;
      }
      applyUser(await response.json());
      stream.close();
      setTimeout(connectStream, 2500);
    }).catch(() => {
      stream.close();
      setTimeout(connectStream, 2500);
    });
  };
}

$("#testButton").addEventListener("click", async () => {
  const button = $("#testButton");
  button.disabled = true;
  button.innerHTML = "Đang gửi…";
  try { await apiFetch(state.tab === "feedback" ? "/api/feedback/test-message" : "/api/test-message", { method: "POST" }); } finally {
    button.disabled = false;
    button.innerHTML = "<span>＋</span> Gửi tin nhắn thử";
  }
});

$("#clearButton").addEventListener("click", async () => {
  if (!state.messages.length || !confirm("Xóa toàn bộ lịch sử đang hiển thị?")) return;
  await apiFetch("/api/messages", { method: "DELETE" });
});

$("#copyButton").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("#webhookUrl").textContent);
  const button = $("#copyButton");
  button.textContent = "✓";
  setTimeout(() => { button.textContent = "⧉"; }, 1400);
});

$("#githubGroupForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#githubGroupSubmit");
  const message = $("#githubGroupMessage");
  button.disabled = true;
  try {
    await sendGithubRequest("PUT", "/api/github/settings", { groupId: $("#githubGroupInput").value.trim() });
    $("#githubGroupInput").value = "";
    message.textContent = "Đã lưu. Bấm Gửi alert thử để kiểm tra bot đã ở trong group";
    message.dataset.state = "success";
    await loadGithub();
  } catch (error) {
    message.textContent = error.message;
    message.dataset.state = "error";
  } finally { button.disabled = false; }
});

$("#githubRepoForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("#githubRepoInput");
  const repo = String(input.value || "").trim();
  if (!repo) return;
  $("#githubRepoSubmit").disabled = true;
  try {
    const data = await sendGithubRequest("POST", "/api/github/repos", { repo });
    input.value = "";
    setGithubMessage(`Đã đăng ký ${data.repo.repo}. ${state.github?.pollingConfigured ? "Đợi lần poll đầu tạo baseline; chỉ thay đổi sau đó mới gửi alert." : "Hãy thêm webhook trên GitHub cho repo này."}`);
    await loadGithub();
  } catch (error) {
    setGithubMessage(error.message, true);
  } finally {
    $("#githubRepoSubmit").disabled = false;
  }
});

$("#githubRepoList").addEventListener("click", async (event) => {
  const repo = event.target?.dataset?.repo;
  if (!repo || !confirm(`Gỡ ${repo} khỏi danh sách theo dõi? Bot sẽ không gửi alert cho repo này nữa.`)) return;
  try {
    await sendGithubRequest("DELETE", "/api/github/repos", { repo });
    setGithubMessage(`Đã gỡ ${repo}. Có thể xóa webhook tương ứng trên GitHub.`);
    await loadGithub();
  } catch (error) {
    setGithubMessage(error.message, true);
  }
});

$("#githubTestButton").addEventListener("click", async () => {
  const button = $("#githubTestButton");
  button.disabled = true;
  try {
    const result = await sendGithubRequest("POST", "/api/github/test-alert");
    setGithubMessage(result.alertForm === "fallback" ? "Đã gửi alert thử không có nút (fallback) vào group SeaTalk." : "Đã gửi alert thử có nút mở liên kết vào group SeaTalk.");
  } catch (error) {
    setGithubMessage(error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("#githubCopyButton").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("#githubWebhookUrl").textContent);
  const button = $("#githubCopyButton");
  button.textContent = "✓";
  setTimeout(() => { button.textContent = "⧉"; }, 1400);
});

$("#logoutButton").addEventListener("click", async () => {
  const response = await apiFetch("/auth/logout", { method: "POST" });
  if (response.ok) window.location.assign("/login?loggedout=1");
});

async function initializeDashboard() {
  const response = await apiFetch("/api/me");
  if (!response.ok) {
    setConnection("offline", "Không xác thực được phiên đăng nhập");
    return;
  }
  applyUser(await response.json());
  await Promise.all([
    loadMessages().catch(() => setConnection("offline", "Không kết nối được")),
    loadGoogleStatus(),
    loadGithub(),
  ]);
  connectStream();
}

selectTab(tabFromLocation());
initializeDashboard().catch(() => setConnection("offline", "Không kết nối được"));

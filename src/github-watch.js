import {
  classifyGithubDelivery,
  createRecentSet,
  repoKey,
  verifyGithubSignature,
} from "./github-webhook.js";

import { buildGithubPrAlertMessage } from "./github-card.js";

function safeSeaTalkFailure(error) {
  const status = Number(error?.httpStatus), code = Number(error?.code);
  if (Number.isInteger(status) && status >= 100 && status <= 599) {
    return `SeaTalk từ chối tin nhắn (HTTP ${status}${error.code !== undefined && error.code !== null && Number.isFinite(code) ? `, code ${code}` : ""})`;
  }
  return "Không kết nối được SeaTalk";
}

function header(headers, name) {
  const raw = headers?.[name.toLowerCase()];
  return Array.isArray(raw) ? String(raw[0] || "") : String(raw || "");
}

function createGithubWatcher({
  secret = "",
  groupId = "",
  getGroupId = () => groupId,
  settings,
  seatalk,
  registry,
  broadcast = () => {},
  log = console,
  maxEvents = 100,
  now = () => new Date(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const events = [];
  const deliveries = createRecentSet(1000);
  const alerts = createRecentSet(2000);
  const lastDelivery = new Map();
  const pending = new Map();
  const retries = new Map();
  const abandoned = createRecentSet(2000);
  let poller;
  let buttonsRejected = false;
  let retryTimer;
  let stopped = false;
  let sequence = 0;

  function status() {
    return {
      webhookConfigured: Boolean(secret),
      pollingConfigured: Boolean(poller?.enabled),
      polling: poller?.enabled ? poller.status() : null,
      groupConfigured: Boolean(getGroupId()),
      ...settings?.status(),
      seatalkConfigured: Boolean(seatalk?.isConfigured?.()),
      registryError: registry.loadError || "",
      registryWarning: registry.warning || "",
      registryStorage: registry.storage || "file local",
      alertWarning: canSend() ? "" : "Chưa cấu hình gửi alert",
      repos: registry.list().map((entry) => ({ ...entry, ...poller?.repoStatus(entry.repo), lastDeliveryAt: lastDelivery.get(repoKey(entry.repo)) || null })),
    };
  }

  function snapshot() {
    return { ...status(), events };
  }

  function publishRepos() {
    broadcast({ type: "github_status", github: status() });
  }

  function addEvent(record) {
    events.unshift(record);
    if (events.length > maxEvents) events.length = maxEvents;
    broadcast({ type: "github_event", event: record });
    return record;
  }

  function updateEvent(record, patch) {
    Object.assign(record, patch);
    broadcast({ type: "github_event_update", id: record.id, event: record });
  }

  async function sendAlert(alert) {
    const form = buttonsRejected ? "fallback" : "buttons";
    try {
      const result = await seatalk.sendGroupChat(getGroupId(), buildGithubPrAlertMessage(alert, { buttons: !buttonsRejected }));
      return { result, form };
    } catch (error) {
      const status = Number(error.httpStatus), code = Number(error.code);
      const apiRejection = (status >= 200 && status < 300 || status >= 400 && status < 500)
        && error.code !== undefined && error.code !== null && Number.isFinite(code) && code !== 0;
      if (form !== "buttons" || !apiRejection) throw error;
      buttonsRejected = true;
      log.error?.("GitHub PR redirect buttons rejected.", { httpStatus: status, code });
      const result = await seatalk.sendGroupChat(getGroupId(), buildGithubPrAlertMessage(alert, { buttons: false }));
      return { result, form: "fallback" };
    }
  }

  function canSend() { return Boolean(getGroupId() && seatalk?.isConfigured?.()); }

  function scheduleRetry() {
    clearTimer(retryTimer);
    retryTimer = null;
    if (stopped) return;
    const due = [...retries.values()].filter((item) => !pending.has(item.alert.id)).map((item) => item.nextAttemptAt);
    if (!due.length) return;
    retryTimer = setTimer(() => retryAlerts(), Math.max(0, Math.min(...due) - now().getTime()));
    retryTimer?.unref?.();
  }

  async function finishAlert(record, alert, status) {
    retries.delete(alert.id);
    alerts.add(alert.id);
    if (status === "given_up") abandoned.add(alert.id);
    updateEvent(record, { alertStatus: status, nextAttemptAt: null,
      ...(status === "given_up" ? { alertError: "Bỏ qua sau nhiều lần gửi lỗi" } : {}) });
    await poller?.advanceAlert?.(alert);
    return true;
  }

  async function deliverAlert(record, alert) {
    if (settings) await settings.ensureLoaded();
    if (!canSend()) {
      updateEvent(record, {
        alertError: !getGroupId() ? "Chưa cấu hình Group ID (nhập ở dashboard hoặc GITHUB_ALERT_SEATALK_GROUP_ID)" : "Chưa cấu hình GITHUB_SEATALK_APP_ID/GITHUB_SEATALK_APP_SECRET hoặc GITHUB_SEATALK_ACCESS_TOKEN cho bot GitHub PR.",
      });
      return finishAlert(record, alert, "not_configured");
    }
    const item = retries.get(alert.id);
    if (item && (record.attempts >= 20 || now().getTime() - item.createdAt >= 86400000)) {
      return finishAlert(record, alert, "given_up");
    }
    if (item && item.nextAttemptAt > now().getTime()) return false;
    const retry = item || { record, alert, createdAt: now().getTime(), nextAttemptAt: 0 };
    retries.set(alert.id, retry);
    updateEvent(record, { alertStatus: "sending", alertError: "", attempts: (record.attempts || 0) + 1,
      lastAttemptAt: now().toISOString(), nextAttemptAt: null });
    try {
      const { result, form } = await sendAlert(alert);
      updateEvent(record, { alertMessageId: result?.message_id || null, alertForm: form });
      return finishAlert(record, alert, "sent");
    } catch (error) {
      deliveries.delete(record.deliveryId);
      updateEvent(record, { alertStatus: "failed", alertError: safeSeaTalkFailure(error) });
      log.error?.("GitHub PR alert failed.", safeSeaTalkFailure(error));
      if (record.attempts >= 20 || now().getTime() - retry.createdAt >= 86400000) return finishAlert(record, alert, "given_up");
      const delay = [30000, 60000, 120000, 300000][record.attempts - 1] || 600000;
      retry.nextAttemptAt = Math.min(now().getTime() + delay, retry.createdAt + 86400000);
      updateEvent(record, { nextAttemptAt: new Date(retry.nextAttemptAt).toISOString() });
      return false;
    }
  }

  async function retryAlerts() {
    try {
      for (const { record, alert } of [...retries.values()]) {
        if (stopped) break;
        await queueAlert(record, alert);
      }
    } finally { scheduleRetry(); }
  }

  function queueAlert(record, alert) {
    const existing = pending.get(alert.id);
    if (existing) return existing;
    if (alerts.has(alert.id)) return Promise.resolve(record.alertStatus === "given_up" ? true : duplicate(record));
    const done = deliverAlert(record, alert).finally(() => { pending.delete(alert.id); scheduleRetry(); });
    pending.set(alert.id, done);
    return done;
  }

  function duplicate(record) {
    updateEvent(record, { alertStatus: "duplicate" });
    return true;
  }

  async function recordAlert(alert, source = "poll") {
    if (abandoned.has(alert.id)) return true;
    if (pending.has(alert.id)) return pending.get(alert.id);
    const retry = retries.get(alert.id);
    if (retry) return queueAlert(retry.record, retry.alert);
    const record = addEvent({
      ...alert, commitDetails: Array.isArray(alert.commitDetails) ? alert.commitDetails.slice(0, 5) : [], id: `gh-${now().getTime()}-${++sequence}`, receivedAt: now().toISOString(),
      source, event: "pull_request", action: alert.type === "PR_UPDATED" ? "synchronize" : "opened",
      status: "accepted", reason: null, alertType: alert.type, alertStatus: "queued", alertError: "",
    });
    return queueAlert(record, alert);
  }

  // Returns the HTTP reply at once; `done` settles after the SeaTalk alert finishes.
  function handleDelivery({ headers = {}, rawBody = Buffer.alloc(0) } = {}) {
    const reply = (statusCode, body, extra = {}) => ({ statusCode, body, done: Promise.resolve(), ...extra });
    if (!secret) return reply(503, { ok: false, error: "GitHub webhook chưa được cấu hình." });
    if (!/^application\/json\b/i.test(header(headers, "content-type"))) {
      return reply(415, { ok: false, error: "Webhook GitHub phải dùng Content type application/json." });
    }
    if (!verifyGithubSignature(secret, rawBody, header(headers, "x-hub-signature-256"))) {
      return reply(401, { ok: false, error: "Chữ ký GitHub không hợp lệ." });
    }
    let payload;
    try {
      payload = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return reply(400, { ok: false, error: "Body phải là JSON hợp lệ." });
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return reply(400, { ok: false, error: "Body phải là JSON object." });
    }

    const deliveryId = header(headers, "x-github-delivery").slice(0, 200);
    if (deliveryId && deliveries.has(deliveryId)) return reply(200, { ok: true, status: "duplicate" });
    deliveries.add(deliveryId);

    const event = header(headers, "x-github-event");
    const result = classifyGithubDelivery({ event, payload, isRegistered: (repo) => registry.has(repo) });
    const receivedAt = now().toISOString();
    if (result.meta.repo && registry.has(result.meta.repo)) {
      lastDelivery.set(repoKey(result.meta.repo), receivedAt);
      publishRepos();
    }

    const record = {
      id: `gh-${Date.now()}-${++sequence}`,
      receivedAt,
      deliveryId,
      source: "webhook",
      ...result.meta,
      status: result.status,
      reason: result.reason,
      alertType: result.alert?.type || null,
      draft: Boolean(result.alert?.draft),
      headSha: result.alert?.headSha || null,
      beforeSha: result.alert?.beforeSha || null,
      alertStatus: result.alert ? "queued" : "none",
      alertError: "",
    };
    const httpStatus = result.status === "ignored" ? 202 : 200;
    log.info?.("GitHub webhook:", JSON.stringify({ status: httpStatus, event: record.event, action: record.action, repo: record.repo, number: record.number, outcome: record.status, reason: record.reason }));

    // Unregistered repositories are logged but kept off the shared dashboard.
    if (result.reason === "unregistered_repo" || result.reason === "missing_repository" || result.reason === "no_repository") {
      return reply(httpStatus, { ok: true, status: result.status, reason: result.reason });
    }
    const retry = result.alert && retries.get(result.alert.id);
    if (retry) {
      return reply(200, { ok: true, status: "accepted", alert: result.alert.type }, { done: queueAlert(retry.record, retry.alert) });
    }
    if (result.alert && pending.has(result.alert.id)) return reply(200, { ok: true, status: "accepted", alert: result.alert.type }, { done: pending.get(result.alert.id) });
    addEvent(record);
    if (!result.alert) return reply(httpStatus, { ok: true, status: result.status, reason: result.reason });
    if (alerts.has(result.alert.id) && !pending.has(result.alert.id)) {
      updateEvent(record, { alertStatus: "duplicate" });
      return reply(200, { ok: true, status: "accepted", alert: "duplicate" });
    }
    const done = queueAlert(record, result.alert);
    return reply(200, { ok: true, status: "accepted", alert: result.alert.type }, { done });
  }

  async function addRepo(repo, options) {
    if (poller?.enabled) {
      const checked = await poller.checkRepo(repo);
      if (!checked.ok) return checked;
      repo = checked.repo;
    }
    const result = await registry.add(repo, options);
    if (result.ok) {
      await poller?.resetRepo(result.repo.repo);
    }
    publishRepos();
    return result;
  }

  async function removeRepo(repo) {
    const result = await registry.remove(repo);
    if (result.ok) {
      for (const [id, retry] of retries) {
        if (repoKey(retry.alert.repo) !== repoKey(result.repo.repo)) continue;
        retries.delete(id);
        updateEvent(retry.record, { alertStatus: "ignored", alertError: "Repo đã được gỡ theo dõi.", nextAttemptAt: null });
      }
      scheduleRetry();
      lastDelivery.delete(repoKey(result.repo.repo));
      await poller?.resetRepo(result.repo.repo);
    }
    publishRepos();
    return result;
  }

  async function sendTestAlert({ requestedBy = "" } = {}) {
    if (settings) await settings.ensureLoaded();
    if (!getGroupId()) return { ok: false, status: 400, error: "Chưa cấu hình Group ID (nhập ở dashboard hoặc GITHUB_ALERT_SEATALK_GROUP_ID)" };
    if (!seatalk?.isConfigured?.()) return { ok: false, status: 400, error: "Chưa cấu hình GITHUB_SEATALK_APP_ID/GITHUB_SEATALK_APP_SECRET hoặc GITHUB_SEATALK_ACCESS_TOKEN cho bot GitHub PR." };
    try {
      const { form } = await sendAlert({
        type: "PR_UPDATED", repo: "owner/repo", number: 1, title: "Tin nhắn thử từ dashboard",
        url: "https://github.com/owner/repo/pull/1", author: "octocat", sender: "octocat", headRef: "feature", baseRef: "main",
        beforeSha: "a".repeat(40), headSha: "b".repeat(40), commitTotal: 2,
        commitDetails: [{ sha: "b".repeat(40), message: "Cập nhật tính năng" }, { sha: "c".repeat(40), message: "Bổ sung kiểm tra" }],
      });
      log.info?.("GitHub test alert:", { requestedBy, alertForm: form });
      return { ok: true, alertForm: form, requestedBy };
    } catch (error) {
      return { ok: false, status: 502, error: safeSeaTalkFailure(error) };
    }
  }

  return { addRepo, handleDelivery, recordAlert, removeRepo, sendTestAlert, snapshot, status, canSend, retryAlerts,
    hasPendingAlert: (id) => retries.has(id) || pending.has(id),
    stop() { stopped = true; clearTimer(retryTimer); },
    attachPoller(value) { poller = value; }, publishRepos };
}

export { buildGithubPrAlertMessage, createGithubWatcher };

import {
  classifyGithubDelivery,
  createRecentSet,
  repoKey,
  verifyGithubSignature,
} from "./github-webhook.js";

const ALERT_TITLES = {
  PR_OPENED: "🆕 Pull request mới",
  PR_REOPENED: "♻️ Pull request được mở lại",
  PR_UPDATED: "🔄 Pull request có commit mới",
};

function shortSha(value) {
  return value ? String(value).slice(0, 7) : "?";
}

function value(field) {
  const text = String(field ?? "").replace(/\s+/g, " ").trim();
  return text || "—";
}

function buildGithubPrAlertMessage(alert) {
  const lines = [
    `**Repo:** ${value(alert.repo)}`,
    `**PR:** #${alert.number} ${value(alert.title)}${alert.draft ? " (draft)" : ""}`,
    `**Tác giả:** ${value(alert.author)}`,
    `**Nhánh:** ${value(alert.headRef)} → ${value(alert.baseRef)}`,
  ];
  if (alert.type === "PR_UPDATED") {
    lines.push(`**Commit:** ${shortSha(alert.beforeSha)} → ${shortSha(alert.headSha)}`);
    if (alert.sender) lines.push(`**Người push:** ${value(alert.sender)}`);
  } else if (alert.headSha) {
    lines.push(`**Head commit:** ${shortSha(alert.headSha)}`);
  }
  if (alert.commits !== null && alert.commits !== undefined) lines.push(`**Tổng số commit:** ${alert.commits}`);
  if (alert.forcePush) lines.push("**Force push:** Có");
  if (alert.commitDetails) {
    for (const commit of alert.commitDetails.slice(0, 5)) {
      lines.push(`${shortSha(commit.sha)} ${value(commit.message).slice(0, 100)} · ${value(commit.author)}`);
    }
    const extra = (alert.commitTotal || alert.commitDetails.length) - Math.min(5, alert.commitDetails.length);
    if (extra > 0) lines.push(`… và ${extra} commit khác`);
    if (alert.truncated) lines.push("Danh sách commit đã rút gọn.");
  }
  lines.push(`**Link:** ${value(alert.url)}`);
  if (alert.type === "PR_UPDATED" && alert.beforeSha && alert.headSha) {
    lines.push(`**So sánh:** https://github.com/${alert.repo}/compare/${alert.beforeSha}...${alert.headSha}`);
  }
  return {
    tag: "interactive_message",
    interactive_message: {
      elements: [
        { element_type: "title", title: { text: `${ALERT_TITLES[alert.type] || "Pull request"} · ${alert.repo} #${alert.number}`.slice(0, 200) } },
        { element_type: "description", description: { format: 1, text: lines.join("\n") } },
      ],
    },
  };
}

function header(headers, name) {
  const raw = headers?.[name.toLowerCase()];
  return Array.isArray(raw) ? String(raw[0] || "") : String(raw || "");
}

function createGithubWatcher({
  secret = "",
  groupId = "",
  seatalk,
  registry,
  broadcast = () => {},
  log = console,
  maxEvents = 100,
  now = () => new Date(),
} = {}) {
  const events = [];
  const deliveries = createRecentSet(1000);
  const alerts = createRecentSet(2000);
  const lastDelivery = new Map();
  const pending = new Map();
  let poller;
  let sequence = 0;

  function status() {
    return {
      webhookConfigured: Boolean(secret),
      pollingConfigured: Boolean(poller?.enabled),
      polling: poller?.enabled ? poller.status() : null,
      groupConfigured: Boolean(groupId),
      seatalkConfigured: Boolean(seatalk?.isConfigured?.()),
      registryError: registry.loadError || "",
      registryStorage: registry.storage || "file local",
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

  async function deliverAlert(record, alert) {
    if (!groupId || !seatalk?.isConfigured?.()) {
      alerts.delete(alert.id);
      updateEvent(record, {
        alertStatus: "not_configured",
        alertError: !groupId ? "Chưa cấu hình GITHUB_ALERT_SEATALK_GROUP_ID." : "Chưa cấu hình GITHUB_SEATALK_APP_ID/GITHUB_SEATALK_APP_SECRET hoặc GITHUB_SEATALK_ACCESS_TOKEN cho bot GitHub PR.",
      });
      return false;
    }
    updateEvent(record, { alertStatus: "sending", alertError: "" });
    try {
      const result = await seatalk.sendGroupChat(groupId, buildGithubPrAlertMessage(alert));
      updateEvent(record, { alertStatus: "sent", alertMessageId: result?.message_id || null });
      return true;
    } catch (error) {
      // Allow a manual GitHub redelivery to retry a failed alert.
      alerts.delete(alert.id);
      deliveries.delete(record.deliveryId);
      updateEvent(record, { alertStatus: "failed", alertError: "Gửi alert SeaTalk thất bại." });
      log.error?.("GitHub PR alert failed.");
      return false;
    }
  }

  function queueAlert(record, alert) {
    const existing = pending.get(alert.id);
    if (existing) return existing.then((sent) => sent ? duplicate(record) : queueAlert(record, alert));
    if (alerts.has(alert.id)) return Promise.resolve(duplicate(record));
    alerts.add(alert.id);
    const done = deliverAlert(record, alert).finally(() => pending.delete(alert.id));
    pending.set(alert.id, done);
    return done;
  }

  function duplicate(record) {
    updateEvent(record, { alertStatus: "duplicate" });
    return true;
  }

  async function recordAlert(alert, source = "poll") {
    const record = addEvent({
      ...alert, id: `gh-${now().getTime()}-${++sequence}`, receivedAt: now().toISOString(),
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
      lastDelivery.delete(repoKey(result.repo.repo));
      await poller?.resetRepo(result.repo.repo);
    }
    publishRepos();
    return result;
  }

  async function sendTestAlert({ requestedBy = "" } = {}) {
    if (!groupId) return { ok: false, status: 400, error: "Chưa cấu hình GITHUB_ALERT_SEATALK_GROUP_ID." };
    if (!seatalk?.isConfigured?.()) return { ok: false, status: 400, error: "Chưa cấu hình GITHUB_SEATALK_APP_ID/GITHUB_SEATALK_APP_SECRET hoặc GITHUB_SEATALK_ACCESS_TOKEN cho bot GitHub PR." };
    try {
      await seatalk.sendGroupChat(groupId, buildGithubPrAlertMessage({
        type: "PR_OPENED", repo: "owner/repo", number: 1, title: `Tin nhắn thử từ dashboard${requestedBy ? ` (${requestedBy})` : ""}`,
        url: "https://github.com/owner/repo/pull/1", author: "octocat", headRef: "feature", baseRef: "main", headSha: null, commits: null,
      }));
      return { ok: true };
    } catch (error) {
      return { ok: false, status: 502, error: "Gửi alert thử thất bại." };
    }
  }

  return { addRepo, handleDelivery, recordAlert, removeRepo, sendTestAlert, snapshot, status,
    attachPoller(value) { poller = value; }, publishRepos };
}

export { buildGithubPrAlertMessage, createGithubWatcher };

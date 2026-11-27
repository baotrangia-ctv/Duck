import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
function setup({ role = "owner", hash = "#tasks", remembered = "tasks" } = {}) {
  const nodes = new Map(), calls = [], events = {}, storage = new Map([["inbox-tab", remembered]]);
  function node(selector = "") {
    if (nodes.has(selector)) return nodes.get(selector);
    const value = {
      textContent: "", innerHTML: "", hidden: false, dataset: {}, style: {}, children: [], handlers: {},
      addEventListener: (event, handler) => { value.handlers[event] = handler; },
      setAttribute: (key, text) => { value[key] = text; },
      append: (child) => { value.children.push(child); child.parent = value; },
      remove: () => { value.parent.children = value.parent.children.filter((item) => item !== value); },
      querySelectorAll: () => value.children,
      focus: () => { value.focused = true; },
    };
    if (selector) nodes.set(selector, value);
    return value;
  }
  const tabs = ["tasks", "feedback"].map((bot) => { const tab = node(`#${bot}Tab`); tab.dataset.bot = bot; return tab; });
  const globals = {
    URL,
    document: { querySelector: node, querySelectorAll: () => tabs, createElement: () => node() },
    window: { location: { origin: "http://localhost", hash, assign() {} }, addEventListener: (name, handler) => { events[name] = handler; } },
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    navigator: { clipboard: { writeText: async () => {} } }, confirm: () => true, setTimeout: () => {},
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, status: 200, json: async () => url === "/api/me" ? { role, email: "u@example.com" }
        : url === "/api/messages" ? { messages: [] }
          : url === "/api/google/status" ? { configured: true, authorized: true, sheetAccess: true, writeEnabled: true }
            : { configured: false, botEnabled: false, writeEnabled: false } };
    },
    EventSource: class { constructor() { globals.stream = this; } },
  };
  const api = runInNewContext(source + "\n({ state, selectTab, applySnapshot, render, renderGoogleStatus })", globals);
  return { api, globals, node, calls, events, storage };
}

const record = (bot, description) => ({ id: "same", bot, receivedAt: "2026-11-06T05:00:00Z", parsed: { kind: "message", title: description }, processing: { extraction: { status: bot === "tasks" ? "complete" : "extracted", description, taskContent: description, type: "BUG", name: "u@example.com", category: "UI/UX", createdAt: "11/06/2026" }, sheet: { status: "awaiting_confirmation" }, confirmation: { status: "sent" } } });

test("GitHub always-visible setup, seed controls and poll health escape text", async () => {
  const s = setup(); await new Promise((resolve) => setImmediate(resolve));
  for (const [webhookConfigured, pollingConfigured] of [[false, true], [true, false], [true, true], [false, false]]) {
    s.globals.stream.onmessage({ data: JSON.stringify({ type: "github_status", github: {
      webhookConfigured, pollingConfigured, groupConfigured: true, seatalkConfigured: true,
      polling: { nextPollAt: "2026-11-27T01:00:00Z", error: "<b>Bị giới hạn GitHub API đến 08:00</b>" },
      repos: [{ repo: "o/r", fromConfig: true, initialized: false, lastError: "<img src=x onerror=evil>" }],
    } }) });
    const status = s.node("#githubStatusList").innerHTML;
    assert.equal(s.node("#githubWebhookSetup").hidden, false);
    assert.equal(s.node("#githubWebhookBadge").textContent, webhookConfigured ? "Đang bật" : "Chưa bật");
    assert.equal(s.node("#githubPollingBadge").textContent, pollingConfigured ? "Đang bật" : "Chưa bật");
    assert.equal(s.node("#githubPollingSetup").hidden, false);
    assert.equal(s.node("#githubWebhookAddress").hidden, false);
    assert.doesNotMatch(status, /Thiếu GITHUB_WEBHOOK_SECRET|<b>/);
    assert.match(status, /&lt;b&gt;Bị giới hạn/);
    assert.match(status, /Lần poll tiếp theo/);
    assert.equal(/Chưa bật chế độ/.test(status), !webhookConfigured && !pollingConfigured);
    const repos = s.node("#githubRepoList").innerHTML;
    assert.match(repos, /từ cấu hình/);
    assert.doesNotMatch(repos, /data-repo=|<img/);
    if (pollingConfigured) {
      assert.match(repos, /Đang tạo baseline/);
      assert.match(repos, /&lt;img/);
    }
  }
  s.globals.stream.onmessage({ data: JSON.stringify({ type: "github_status", github: {
    pollingConfigured: true, repos: [{ repo: "o/r", initialized: true, lastPollAt: "2026-11-27T01:00:00Z", truncated: true }],
  } }) });
  assert.match(s.node("#githubRepoList").innerHTML, /Lần poll gần nhất/);
  assert.match(s.node("#githubRepoList").innerHTML, /rút gọn/);
});

test("feedback duplicate note appears in the dashboard feed and table only for feedback", async () => {
  const s = setup(); await new Promise((resolve) => setImmediate(resolve));
  const item = record("feedback", "Duplicate");
  item.processing.sheet = { status: "written", duplicateOf: [12, 15] };
  s.api.applySnapshot([item]);
  s.api.selectTab("feedback");
  assert.match(s.node("#feedbackTableBody").innerHTML, /Có thể trùng với No 12, 15/);
  assert.match(s.node("#feed").children[0].innerHTML, /Có thể trùng với No 12, 15/);
});

test("dashboard tabs filter metrics, feed and table and escape feedback text", async () => {
  const s = setup(); await new Promise((resolve) => setImmediate(resolve));
  s.api.applySnapshot([record("tasks", "Task only"), record("feedback", "<img onerror=evil>Feedback only")]);
  assert.equal(s.node("#messageCount").textContent, 1);
  assert.equal(s.node("#feedbackTable").hidden, true);
  assert.match(s.node("#tasksTableBody").innerHTML, /Task only/);
  s.api.selectTab("feedback");
  assert.equal(s.node("#tasksTable").hidden, true);
  assert.equal(s.node("#feedbackTable").hidden, false);
  assert.equal(s.node("#webhookUrl").textContent, "http://localhost/feedback/callback");
  assert.match(s.node("#feedbackTableBody").innerHTML, /&lt;img onerror=evil&gt;/);
  assert.match(s.node("#feedbackTableBody").innerHTML, /N\/A/);
  assert.match(s.node("#googleStatusTitle").textContent, /Chưa cấu hình/);
  assert.doesNotMatch(s.node("#feed").children[0].innerHTML, /Task only/);
  assert.equal(s.storage.get("inbox-tab"), "feedback");
  await s.node("#testButton").handlers.click();
  assert.equal(s.calls.at(-1).url, "/api/feedback/test-message");
  s.api.selectTab("tasks");
  assert.match(s.node("#googleStatusTitle").textContent, /Đã truy cập/);
});

test("hash routing and remembered tabs work for viewers; keyboard navigation and SSE are bot-specific", async () => {
  const s = setup({ role: "viewer", hash: "", remembered: "feedback" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(s.api.state.tab, "feedback");
  assert.equal(s.node("#testButton").hidden, true);
  assert.equal(s.node("#clearButton").hidden, true);
  s.globals.window.location.hash = "#tasks"; s.events.hashchange();
  assert.equal(s.api.state.tab, "tasks");
  s.node("#tasksTab").handlers.keydown({ key: "ArrowRight", preventDefault() {} });
  assert.equal(s.node("#feedbackTab").focused, true);
  assert.equal(s.node("#feedbackTab")["aria-selected"], "true");
  s.api.applySnapshot([record("tasks", "Task"), record("feedback", "Feedback")]);
  s.globals.stream.onmessage({ data: JSON.stringify({ type: "processing", id: "same", bot: "feedback", processing: { extraction: { status: "extracted", description: "Changed" } } }) });
  assert.equal(s.api.state.messages[0].processing.extraction.taskContent, "Task");
  assert.equal(s.api.state.messages[1].processing.extraction.description, "Changed");
  s.globals.stream.onmessage({ data: '{"type":"clear"}' });
  assert.equal(s.api.state.messages.length, 0);
  assert.equal(s.node("#messageCount").textContent, 0);
});


test("live messages retain 100 records per bot and processing still reaches the quiet tab", async () => {
  for (const [quiet, busy] of [["feedback", "tasks"], ["tasks", "feedback"]]) {
    const s = setup(); await new Promise((resolve) => setImmediate(resolve));
    s.api.applySnapshot([record(quiet, "Keep this")]);
    for (let i = 0; i < 105; i++) {
      s.globals.stream.onmessage({ data: JSON.stringify({ type: "message", message: { ...record(busy, `Message ${i}`), id: `busy-${i}` } }) });
    }
    assert.equal(s.api.state.messages.length, 101);
    assert.equal(s.api.state.messages[0].id, "busy-104");
    s.globals.stream.onmessage({ data: JSON.stringify({ type: "processing", id: "same", bot: quiet, processing: { sheet: { status: "written" } } }) });
    assert.equal(s.api.state.messages.at(-1).processing.sheet.status, "written");
  }
});

test("GitHub tab shows repos and escaped live PR events; only owners can change repos", async () => {
  for (const role of ["owner", "viewer"]) {
    const s = setup({ role, hash: "#github" }); await new Promise((resolve) => setImmediate(resolve));
    assert.equal(s.node("#botPanel").hidden, true);
    assert.equal(s.node("#githubPanel").hidden, false);
    assert.equal(s.node("#githubRepoForm").hidden, role !== "owner");
    s.globals.stream.onmessage({ data: JSON.stringify({ type: "snapshot", messages: [], github: {
      webhookConfigured: true, groupConfigured: false, seatalkConfigured: true,
      repos: [{ repo: "owner/repo", addedBy: "o@example.com", lastDeliveryAt: null }],
      events: [{ id: "e1", receivedAt: "2026-11-27T01:00:00Z", repo: "owner/repo", number: 3, title: "<b>x</b>", url: "javascript:alert(1)", alertType: "PR_OPENED", alertStatus: "sent", sender: "a" }],
    } }) });
    assert.equal(s.node("#githubWebhookUrl").textContent, "http://localhost/webhook/github");
    assert.match(s.node("#githubRepoList").innerHTML, /owner\/repo/);
    assert.equal(/data-repo=/.test(s.node("#githubRepoList").innerHTML), role === "owner");
    assert.match(s.node("#githubStatusList").innerHTML, /Chưa cấu hình Group ID/);
    const body = s.node("#githubEventBody").innerHTML;
    assert.match(body, /&lt;b&gt;x&lt;\/b&gt;/);
    assert.doesNotMatch(body, /javascript:/);
    assert.match(body, /PR mới/);
    s.globals.stream.onmessage({ data: JSON.stringify({ type: "github_event_update", id: "e1", event: { id: "e1", repo: "owner/repo", alertType: "PR_OPENED", alertStatus: "failed", alertError: "SeaTalk down" } }) });
    assert.match(s.node("#githubEventBody").innerHTML, /Gửi lỗi.*SeaTalk down/);
  }
});


test("GitHub warnings, retry updates and delivered card form appear safely in the dashboard", async () => {
  const s = setup({ hash: "#github" }); await new Promise((resolve) => setImmediate(resolve));
  s.globals.stream.onmessage({ data: JSON.stringify({ type: "snapshot", messages: [], github: {
    registryStorage: "Google Sheet · tab <custom>", registryWarning: "Dòng <3, 5>", registryError: "<read error>", alertWarning: "Chưa cấu hình gửi alert",
    pollingConfigured: true, polling: { budgetWarning: "26 repo × 30 giây" },
    repos: [{ repo: "o/r", stateWarning: "<write error>" }],
    events: [{ id: "retry", alertType: "PR_UPDATED", alertStatus: "failed", attempts: 1 }],
  } }) });
  assert.match(s.node("#githubStatusList").innerHTML, /Google Sheet · tab &lt;custom&gt;/);
  assert.match(s.node("#githubStatusList").innerHTML, /26 repo × 30 giây/);
  assert.match(s.node("#githubStatusList").innerHTML, /Dòng &lt;3, 5&gt;/);
  assert.match(s.node("#githubStatusList").innerHTML, /Chưa cấu hình gửi alert/);
  assert.match(s.node("#githubRepoList").innerHTML, /&lt;write error&gt;/);
  s.globals.stream.onmessage({ data: JSON.stringify({ type: "github_event_update", id: "retry", event: {
    id: "retry", alertType: "PR_UPDATED", alertStatus: "sent", attempts: 2, lastAttemptAt: "2026-11-27T00:01:00Z", alertForm: "fallback",
  } }) });
  assert.equal(s.api.state.github.events.length, 1);
  assert.match(s.node("#githubEventBody").innerHTML, /2 lần thử/);
  assert.match(s.node("#githubEventBody").innerHTML, /Không có nút \(fallback\)/);
  for (const alertForm of ["buttons", "fallback"]) {
    s.globals.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, alertForm }) });
    await s.node("#githubTestButton").handlers.click();
    assert.match(s.node("#githubRepoMessage").textContent, alertForm === "fallback" ? /không có nút/ : /có nút mở liên kết/);
  }
});

test("GitHub setup explains both detectors without collecting credentials", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /id="github(?:Webhook|Polling)Setup" hidden/);
  for (const text of ["Thêm Webhook trên GitHub", "Thêm GitHub Token", "Fine-grained tokens", "Only select repositories", "Pull requests: Read-only", "Contents: Read-only", "Cần URL public", "managing-your-personal-access-tokens"]) assert.ok(html.includes(text), text);
});

test("GitHub event table has five columns and escaped commit summaries with restricted links", async () => {
  const s = setup(); await new Promise((resolve) => setImmediate(resolve));
  const show = (event) => {
    s.globals.stream.onmessage({ data: JSON.stringify({ type: "snapshot", messages: [], github: { events: [event] } }) });
    return s.node("#githubEventBody").innerHTML;
  };
  const event = { alertType: "PR_UPDATED", repo: "o/r", sender: "secret-sender", source: "poll", forcePush: true, commitTotal: 7,
    commitDetails: Array.from({ length: 5 }, () => ({ sha: "a".repeat(40), message: "<img onerror=x>\nsecond line" })) };
  let html = show(event);
  assert.equal((html.match(/<td/g) || []).length, 5);
  assert.match(html, /7 commit mới · force push/);
  assert.equal((html.match(/ — /g) || []).length, 3);
  assert.match(html, /… và 4 commit khác/);
  assert.match(html, /&lt;img onerror=x&gt;/);
  assert.match(html, /https:\/\/github.com\/o\/r\/commit\/a{40}/);
  assert.match(html, /github-repo-meta">polling/);
  assert.doesNotMatch(html, /secret-sender|second line|<img/);
  assert.match(show({ ...event, commitTotal: 3, commitDetails: event.commitDetails.slice(0, 1) }), /… và 2 commit khác/);
  html = show({ ...event, commitDetails: [], beforeSha: "a".repeat(40), headSha: "b".repeat(40) });
  assert.match(html, /Commit mới \(aaaaaaa → bbbbbbb\)/);
  assert.match(html, /compare\/a{40}\.\.\.b{40}/);
  for (const repo of ["evil.test/o/r", "user@github.com/o", "../o"]) {
    assert.doesNotMatch(show({ ...event, repo }), /href=/);
  }
  assert.doesNotMatch(show({ ...event, commitDetails: [{ sha: "<bad>", message: "ok" }] }), /href=/);
  assert.doesNotMatch(show({ ...event, commitDetails: [], beforeSha: "bad!", headSha: "abcdef0" }), /href=/);
  assert.doesNotMatch(show({ url: "https://user:pass@github.com/o/r", alertType: "PR_OPENED" }), /href=/);
  for (const [alertType, label] of [["PR_OPENED", "PR mới"], ["PR_REOPENED", "PR mở lại"]]) assert.ok(show({ alertType, draft: true }).includes(`${label} (draft)`));
  assert.match(show({ status: "ping" }), /Ping/);
  const markup = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const header = markup.match(/id="githubEventTable">([\s\S]*?)<tbody/)[1];
  assert.equal((header.match(/<th>/g) || []).length, 5);
  assert.doesNotMatch(header, /NGƯỜI GỬI/);
});

test("GitHub Group ID form is owner-only, escapes status and saves or clears without losing errors", async () => {
  for (const role of ["owner", "viewer"]) {
    const s = setup({ role }); await new Promise((resolve) => setImmediate(resolve));
    assert.equal(s.node("#githubGroupForm").hidden, role !== "owner");
    s.globals.stream.onmessage({ data: JSON.stringify({ type: "github_status", github: {
      groupConfigured: true, groupSource: "Website (<Sheet>)", settingsError: "<read error>", groupId: role === "owner" ? "owner-group" : "Đã cấu hình",
    } }) });
    assert.match(s.node("#githubStatusList").innerHTML, /Website \(&lt;Sheet&gt;\)/);
    assert.match(s.node("#githubStatusList").innerHTML, /&lt;read error&gt;/);
    assert.equal(s.node("#githubGroupValue").textContent, role === "owner" ? "owner-group" : "");
    if (role !== "owner") continue;
    for (const value of ["new-group", ""]) {
      s.node("#githubGroupInput").value = value;
      await s.node("#githubGroupForm").handlers.submit({ preventDefault() {} });
      const call = s.calls.findLast((item) => item.url === "/api/github/settings");
      assert.equal(call.options.method, "PUT");
      assert.equal(JSON.parse(call.options.body).groupId, value);
      assert.match(s.node("#githubGroupMessage").textContent, /Bấm Gửi alert thử/);
    }
    s.globals.fetch = async () => ({ ok: false, status: 503, json: async () => ({ error: "Không lưu được" }) });
    s.node("#githubGroupInput").value = "keep-on-error";
    await s.node("#githubGroupForm").handlers.submit({ preventDefault() {} });
    assert.equal(s.node("#githubGroupInput").value, "keep-on-error");
    assert.equal(s.node("#githubGroupMessage").dataset.state, "error");
    assert.equal(s.node("#githubGroupSubmit").disabled, false);
  }
});

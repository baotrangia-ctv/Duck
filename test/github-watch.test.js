import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authorizeRequest } from "../src/access-control.js";
import { createGithubRepoRegistry } from "../src/github-repos.js";
import { buildGithubPrAlertMessage, createGithubWatcher } from "../src/github-watch.js";
import { classifyGithubDelivery, normalizeRepoName, verifyGithubSignature } from "../src/github-webhook.js";

const SECRET = "github-fake-secret";

function sign(body, secret = SECRET) {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function prPayload({ action = "opened", repo = "Owner/Repo", number = 7, head = "a".repeat(40), before = "b".repeat(40) } = {}) {
  return {
    action, number,
    repository: { full_name: repo },
    sender: { login: "pusher" },
    before, after: head,
    pull_request: {
      number, title: "Thêm tính năng", html_url: `https://github.com/${repo}/pull/${number}`,
      user: { login: "author" }, draft: false, commits: 3,
      head: { ref: "feature", sha: head }, base: { ref: "main" },
    },
  };
}

function setup({ secret = SECRET, groupId = "group-1", configured = true, fail = false, repos = ["owner/repo"] } = {}) {
  const sent = [], packets = [];
  const registry = createGithubRepoRegistry();
  for (const repo of repos) registry.add(repo, { addedBy: "owner@example.com" });
  const seatalk = {
    isConfigured: () => configured,
    sendGroupChat: async (group, message) => {
      if (fail) throw new Error("SeaTalk down");
      sent.push({ group, message });
      return { message_id: `m${sent.length}` };
    },
  };
  const watcher = createGithubWatcher({ secret, groupId, seatalk, registry, broadcast: (p) => packets.push(p), log: { info() {}, error() {} } });
  function deliver(payload, { event = "pull_request", delivery = `d-${Math.random()}`, signature, contentType = "application/json" } = {}) {
    const rawBody = Buffer.from(JSON.stringify(payload));
    return watcher.handleDelivery({
      rawBody,
      headers: {
        "content-type": contentType, "x-github-event": event, "x-github-delivery": delivery,
        "x-hub-signature-256": signature ?? sign(rawBody, secret || "x"),
      },
    });
  }
  return { watcher, registry, sent, packets, deliver };
}

test("signature verification is HMAC-SHA256 over the raw body and fails closed", () => {
  const body = Buffer.from("{}");
  assert.equal(verifyGithubSignature(SECRET, body, sign(body)), true);
  assert.equal(verifyGithubSignature(SECRET, body, sign(body).toUpperCase().replace("SHA256", "sha256")), true);
  assert.equal(verifyGithubSignature(SECRET, body, sign(body, "other")), false);
  assert.equal(verifyGithubSignature(SECRET, body, "sha1=abc"), false);
  assert.equal(verifyGithubSignature("", body, sign(body, "")), false);
});

test("repo names accept owner/name and GitHub URLs and reject anything else", () => {
  assert.equal(normalizeRepoName(" owner/repo "), "owner/repo");
  assert.equal(normalizeRepoName("https://github.com/Owner/Repo.git"), "Owner/Repo");
  assert.equal(normalizeRepoName("github.com/owner/my.repo/pulls"), "owner/my.repo");
  for (const bad of ["", "owner", "owner/", "/repo", "owner/repo/extra", "-owner/repo", "owner/..", "https://gitlab.com/o/r", "o w/r"]) {
    assert.equal(normalizeRepoName(bad), null, bad);
  }
});

test("only opened, reopened and synchronize pull_request actions of registered repos create alerts", () => {
  const isRegistered = (repo) => repo.toLowerCase() === "owner/repo";
  const opened = classifyGithubDelivery({ event: "pull_request", payload: prPayload(), isRegistered });
  assert.equal(opened.alert.type, "PR_OPENED");
  assert.equal(opened.alert.beforeSha, null);
  const updated = classifyGithubDelivery({ event: "pull_request", payload: prPayload({ action: "synchronize" }), isRegistered });
  assert.equal(updated.alert.type, "PR_UPDATED");
  assert.equal(updated.alert.beforeSha, "b".repeat(40));
  assert.equal(classifyGithubDelivery({ event: "pull_request", payload: prPayload({ action: "reopened" }), isRegistered }).alert.type, "PR_REOPENED");
  assert.equal(classifyGithubDelivery({ event: "pull_request", payload: prPayload({ action: "closed" }), isRegistered }).reason, "unhandled_action");
  assert.equal(classifyGithubDelivery({ event: "push", payload: prPayload(), isRegistered }).reason, "unhandled_event");
  assert.equal(classifyGithubDelivery({ event: "pull_request", payload: prPayload({ repo: "else/repo" }), isRegistered }).reason, "unregistered_repo");
  assert.equal(classifyGithubDelivery({ event: "ping", payload: { repository: { full_name: "owner/repo" } }, isRegistered }).status, "ping");
});

test("alert card is Vietnamese and carries repo, PR, branches, commits and links", () => {
  const { alert } = classifyGithubDelivery({ event: "pull_request", payload: prPayload({ action: "synchronize" }), isRegistered: () => true });
  const card = buildGithubPrAlertMessage(alert);
  const [title, description] = card.interactive_message.elements;
  assert.equal(title.title.text, "🔄 PR cập nhật · Owner/Repo #7");
  assert.match(description.description.text, /\*\*Thêm tính năng\*\*/);
  assert.match(description.description.text, /feature → main/);
  assert.match(description.description.text, /Có commit mới \(bbbbbbb → aaaaaaa\)/);
  assert.match(card.interactive_message.elements[2].button.mobile_link.path, /compare\/b{40}\.\.\.a{40}/);
});

test("webhook sends one group alert per PR head and ignores redeliveries", async () => {
  const s = setup();
  const first = s.deliver(prPayload(), { delivery: "one" });
  assert.equal(first.statusCode, 200);
  await first.done;
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].group, "group-1");
  assert.equal((await s.deliver(prPayload(), { delivery: "one" }).body).status, "duplicate");
  const sameHead = s.deliver(prPayload(), { delivery: "two" });
  await sameHead.done;
  assert.equal(sameHead.body.alert, "duplicate");
  const push = s.deliver(prPayload({ action: "synchronize", head: "c".repeat(40) }), { delivery: "three" });
  await push.done;
  assert.equal(s.sent.length, 2);
  const events = s.watcher.snapshot().events;
  assert.deepEqual(events.map((item) => item.alertStatus), ["sent", "duplicate", "sent"]);
  assert.ok(s.packets.some((packet) => packet.type === "github_event_update" && packet.event.alertStatus === "sent"));
  assert.ok(s.watcher.snapshot().repos[0].lastDeliveryAt);
});

test("webhook rejects missing secret, bad signature, wrong content type and invalid JSON", () => {
  assert.equal(setup({ secret: "" }).deliver(prPayload()).statusCode, 503);
  const s = setup();
  assert.equal(s.deliver(prPayload(), { signature: "sha256=" + "0".repeat(64) }).statusCode, 401);
  assert.equal(s.deliver(prPayload(), { contentType: "application/x-www-form-urlencoded" }).statusCode, 415);
  const rawBody = Buffer.from("not json");
  assert.equal(s.watcher.handleDelivery({ rawBody, headers: { "content-type": "application/json", "x-hub-signature-256": sign(rawBody) } }).statusCode, 400);
  assert.equal(s.watcher.snapshot().events.length, 0);
  assert.equal(s.sent.length, 0);
});

test("unregistered repos are acknowledged but never shown or alerted", async () => {
  const s = setup();
  const result = s.deliver(prPayload({ repo: "other/repo" }));
  await result.done;
  assert.equal(result.statusCode, 202);
  assert.equal(s.watcher.snapshot().events.length, 0);
  assert.equal(s.sent.length, 0);
});

test("missing group configuration and send failures are visible and allow a later retry", async () => {
  const missing = setup({ groupId: "" });
  await missing.deliver(prPayload()).done;
  assert.equal(missing.watcher.snapshot().events[0].alertStatus, "not_configured");
  assert.match(missing.watcher.snapshot().events[0].alertError, /GITHUB_ALERT_SEATALK_GROUP_ID/);

  const failing = setup({ fail: true });
  await failing.deliver(prPayload(), { delivery: "retry" }).done;
  assert.equal(failing.watcher.snapshot().events[0].alertStatus, "failed");
  const redelivery = failing.deliver(prPayload(), { delivery: "retry" });
  assert.notEqual(redelivery.body.status, "duplicate");
  await redelivery.done;
  assert.equal(failing.watcher.snapshot().events.length, 1);
  assert.equal(failing.watcher.snapshot().events[0].attempts, 1);
});

test("registry persists repos atomically, rejects duplicates and refuses to overwrite unreadable files", () => {
  const dir = mkdtempSync(join(tmpdir(), "github-repos-"));
  try {
    const path = join(dir, "nested", "repos.json");
    const registry = createGithubRepoRegistry({ path, now: () => new Date("2026-11-27T00:00:00Z") });
    assert.equal(registry.add("https://github.com/Owner/Repo", { addedBy: "o@example.com" }).ok, true);
    assert.equal(registry.add("owner/repo").status, 409);
    assert.equal(registry.add("bad").status, 400);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).repos, [{ repo: "Owner/Repo", addedBy: "o@example.com", addedAt: "2026-11-27T00:00:00.000Z" }]);
    const reloaded = createGithubRepoRegistry({ path });
    assert.equal(reloaded.has("OWNER/REPO"), true);
    assert.equal(reloaded.remove("owner/repo").ok, true);
    assert.equal(createGithubRepoRegistry({ path }).list().length, 0);
    assert.equal(reloaded.remove("owner/repo").status, 404);

    writeFileSync(path, "{broken");
    const broken = createGithubRepoRegistry({ path });
    assert.match(broken.loadError, /Không đọc được/);
    assert.equal(broken.add("owner/repo").status, 500);
    assert.equal(readFileSync(path, "utf8"), "{broken");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GitHub routes: public signed webhook, viewer status and owner-only repo changes", () => {
  assert.equal(authorizeRequest({ method: "POST", pathname: "/webhook/github" }), "allow");
  assert.equal(authorizeRequest({ method: "GET", pathname: "/webhook/github", role: "viewer" }), "forbidden");
  for (const role of [null, "viewer", "owner"]) {
    assert.equal(authorizeRequest({ method: "GET", pathname: "/api/github", role }), role ? "allow" : "unauthorized");
    for (const [method, pathname] of [["POST", "/api/github/repos"], ["DELETE", "/api/github/repos"], ["POST", "/api/github/test-alert"]]) {
      assert.equal(authorizeRequest({ method, pathname, role }), role === "owner" ? "allow" : role === "viewer" ? "forbidden" : "unauthorized");
    }
  }
});

test("poll event snapshots and SSE retain bounded commit details and flags", async () => {
  const s = setup();
  await s.watcher.recordAlert({ id: "details", repo: "owner/repo", type: "PR_UPDATED", draft: true, forcePush: true, commitTotal: 12,
    commitDetails: Array.from({ length: 12 }, (_, index) => ({ sha: "a".repeat(40), message: `change ${index}` })) });
  for (const event of [s.watcher.snapshot().events[0], s.packets.find((p) => p.type === "github_event").event]) {
    assert.equal(event.commitDetails.length, 5);
    assert.equal(event.commitTotal, 12); assert.equal(event.draft, true); assert.equal(event.forcePush, true);
  }
});

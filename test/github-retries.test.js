import test from "node:test";
import assert from "node:assert/strict";
import { createGithubWatcher } from "../src/github-watch.js";
import { createGithubRepoRegistry } from "../src/github-repos.js";

const alert = { id: "retry-id", type: "PR_UPDATED", repo: "o/r", number: 1, title: "Update",
  url: "https://github.com/o/r/pull/1", beforeSha: "a".repeat(40), headSha: "b".repeat(40) };

function setup(error = new Error("sensitive-token-and-body")) {
  let time = Date.parse("2026-11-27T00:00:00Z"), fail = true, configured = true;
  const calls = [], timers = [], cleared = [], advanced = [], packets = [], logs = [];
  const watcher = createGithubWatcher({ registry: createGithubRepoRegistry({ seeds: "o/r" }), groupId: "group",
    now: () => new Date(time),
    broadcast: (packet) => packets.push(structuredClone(packet)),
    log: { error: (...args) => logs.push(args) },
    setTimer: (fn, delay) => { const timer = { fn, delay }; timers.push(timer); return timer; },
    clearTimer: (timer) => cleared.push(timer),
    seatalk: { isConfigured: () => configured, sendGroupChat: async () => { calls.push(time); if (fail) throw error; return {}; } },
  });
  watcher.attachPoller({ enabled: false, resetRepo() {}, advanceAlert: async (value) => advanced.push(value), repoStatus: () => ({}) });
  return { watcher, calls, timers, cleared, advanced, packets, logs,
    advance: (ms) => { time += ms; }, recover: () => { fail = false; }, unconfigure: () => { configured = false; } };
}

test("one dashboard event survives repeated poll attempts and follows the full backoff schedule", async () => {
  const s = setup();
  assert.equal(await s.watcher.recordAlert(alert), false);
  const record = s.watcher.snapshot().events[0], id = record.id;
  assert.equal(record.attempts, 1);
  for (const delay of [30000, 60000, 120000, 300000, 600000, 600000]) {
    assert.equal(s.timers.at(-1).delay, delay);
    const count = s.calls.length;
    s.advance(delay - 1);
    await s.watcher.recordAlert(alert);
    assert.equal(s.calls.length, count);
    s.advance(1);
    await s.timers.at(-1).fn();
    assert.equal(s.calls.length, count + 1);
    assert.equal(record.attempts, count + 1);
    assert.equal(s.watcher.snapshot().events.length, 1);
    assert.equal(record.id, id);
    assert.equal(record.lastAttemptAt, new Date(s.calls.at(-1)).toISOString());
  }
  s.recover(); s.advance(600000); await s.watcher.retryAlerts();
  assert.equal(record.alertStatus, "sent");
  assert.equal(record.nextAttemptAt, null);
  assert.equal(s.advanced.length, 1);
  assert.equal(s.packets.filter((packet) => packet.type === "github_event").length, 1);
});

test("twentieth failed attempt gives up, advances head and never queues the same alert again", async () => {
  const s = setup(); await s.watcher.recordAlert(alert);
  for (let attempt = 2; attempt <= 20; attempt++) {
    s.advance(s.timers.at(-1).delay);
    await s.watcher.retryAlerts();
  }
  const event = s.watcher.snapshot().events[0];
  assert.equal(s.calls.length, 20);
  assert.equal(event.attempts, 20);
  assert.equal(event.alertStatus, "given_up");
  assert.equal(event.alertError, "Bỏ qua sau nhiều lần gửi lỗi");
  assert.equal(s.advanced.length, 1);
  assert.equal(await s.watcher.recordAlert(alert), true);
  assert.equal(s.calls.length, 20);
  assert.equal(s.watcher.snapshot().events.length, 1);
});

test("24 hour cutoff advances state without another send", async () => {
  const s = setup(); await s.watcher.recordAlert(alert);
  s.advance(86400000); await s.watcher.retryAlerts();
  assert.equal(s.watcher.snapshot().events[0].alertStatus, "given_up");
  assert.equal(s.calls.length, 1); assert.equal(s.advanced.length, 1);
});

for (const [error, reason] of [
  [new Error("sensitive-token-and-body"), "Không kết nối được SeaTalk"],
  [Object.assign(new Error("sensitive-token-and-body"), { httpStatus: 200, code: 1003 }), "SeaTalk từ chối tin nhắn (HTTP 200, code 1003)"],
  [Object.assign(new Error("sensitive-token-and-body"), { httpStatus: 503, code: 42 }), "SeaTalk từ chối tin nhắn (HTTP 503, code 42)"],
  [Object.assign(new Error("sensitive-token-and-body"), { httpStatus: 403, code: "sensitive-token-and-body" }), "SeaTalk từ chối tin nhắn (HTTP 403)"],
]) {
  test(`failure diagnostics are safe: ${reason}`, async () => {
    const s = setup(error); await s.watcher.recordAlert(alert);
    assert.equal(s.watcher.snapshot().events[0].alertError, reason);
    assert.doesNotMatch(JSON.stringify([s.watcher.snapshot(), s.packets, s.logs]), /sensitive-token-and-body/);
    assert.equal((await s.watcher.sendTestAlert()).error, reason);
  });
}

test("removing send configuration consumes pending alerts without a recovery backlog", async () => {
  const s = setup(); await s.watcher.recordAlert(alert);
  s.unconfigure(); s.advance(30000); await s.watcher.retryAlerts();
  assert.equal(s.calls.length, 1);
  assert.equal(s.watcher.snapshot().events[0].alertStatus, "not_configured");
  assert.equal(s.advanced.length, 1);
  assert.equal(s.watcher.hasPendingAlert(alert.id), false);
});

test("shutdown cancels retry scheduling", async () => {
  const s = setup(); await s.watcher.recordAlert(alert);
  const last = s.timers.at(-1); s.watcher.stop();
  assert.ok(s.cleared.includes(last));
  s.advance(30000); await last.fn();
  assert.equal(s.calls.length, 1);
});

test("concurrent detections reuse one pending send and event", async () => {
  let release, count = 0;
  const watcher = createGithubWatcher({ registry: createGithubRepoRegistry(), groupId: "group",
    seatalk: { isConfigured: () => true, sendGroupChat: () => { count++; return new Promise((resolve) => { release = resolve; }); } } });
  const first = watcher.recordAlert(alert), second = watcher.recordAlert(alert);
  assert.equal(count, 1); assert.equal(watcher.snapshot().events.length, 1);
  release({}); assert.deepEqual(await Promise.all([first, second]), [true, true]);
});


test("removing a registered repo cancels its scheduled alerts", async () => {
  const s = setup();
  await s.watcher.addRepo("o/registered");
  await s.watcher.recordAlert({ ...alert, repo: "o/registered" });
  assert.equal((await s.watcher.removeRepo("o/registered")).ok, true);
  s.advance(600000); await s.watcher.retryAlerts();
  assert.equal(s.calls.length, 1);
  assert.equal(s.watcher.hasPendingAlert(alert.id), false);
  assert.equal(s.watcher.snapshot().events[0].alertStatus, "ignored");
});

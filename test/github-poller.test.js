import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import { createGithubPoller } from "../src/github-poller.js";
import { createGithubWatcher } from "../src/github-watch.js";
import { createGithubRepoRegistry } from "../src/github-repos.js";

const TOKEN = "offline-pat-never-expose";
const sha = (letter) => letter.repeat(40);
function pr(number = 1, head = "a", extra = {}) {
  return { number, title: "PR <title>", html_url: `https://github.com/o/r/pull/${number}`,
    user: { login: "author" }, draft: true, commits: 3,
    head: { sha: sha(head), ref: "feature" }, base: { ref: "master" }, ...extra };
}
function reply(body = [], status = 200, headers = {}) {
  return new Response(status === 304 ? null : JSON.stringify(body), { status, headers });
}
function setup(options = {}) {
  const calls = [], sent = [], packets = [], logs = [], timers = [], cleared = [];
  let time = Date.parse("2026-11-27T00:00:00Z");
  let responses = [];
  let fail = false;
  let configured = true;
  const registry = options.registry || createGithubRepoRegistry({ seeds: "o/r" });
  const watcher = createGithubWatcher({ registry, secret: "fake-secret", groupId: "group",
    now: () => new Date(time), broadcast: (packet) => packets.push(structuredClone(packet)),
    log: { info: (...args) => logs.push(args), error: (...args) => logs.push(args) },
    seatalk: { isConfigured: () => configured, sendGroupChat: async (group, message) => {
      if (fail) throw new Error(TOKEN);
      sent.push({ group, message }); return {};
    } },
  });
  const poller = createGithubPoller({ token: TOKEN, registry, watcher,
    now: () => new Date(time), fetchImpl: async (url, config) => {
      calls.push({ url, config });
      assert.ok(responses.length, `Unexpected request: ${url}`);
      const response = responses.shift();
      if (typeof response === "function") return response(url, config);
      return response;
    }, setTimer: (fn, delay) => { const timer = { fn, delay }; timers.push(timer); return timer; },
    clearTimer: (timer) => cleared.push(timer), ...options,
  });
  watcher.attachPoller(poller);
  return { poller, watcher, registry, calls, sent, packets, logs, timers, cleared,
    respond: (...values) => { responses.push(...values); },
    advance: (ms) => { time += ms; }, fail: (value) => { fail = value; }, configured: (value) => { configured = value; } };
}
function withTemp(t) {
  const dir = mkdtempSync(join(tmpdir(), "github-poller-test-"));
  t.after(() => {
    assert.ok(resolve(dir).startsWith(resolve(tmpdir()) + sep));
    rmSync(dir, { recursive: true, force: true });
  });
  return join(dir, "state.json");
}

test("baseline is silent, then opened and changed heads use shared alerts and compare commits", async () => {
  const s = setup();
  s.respond(reply([pr()])); await s.poller.cycle();
  assert.equal(s.sent.length, 0);
  assert.equal(s.poller.repoStatus("O/R").initialized, true);
  s.respond(reply([pr(), pr(2)])); await s.poller.cycle();
  assert.equal(s.sent.length, 1);
  assert.equal(s.watcher.snapshot().events[0].alertType, "PR_OPENED");
  const commits = Array.from({ length: 25 }, (_, i) => ({ sha: sha("c"), commit: { message: `commit ${i} ${"x".repeat(150)}\nsecond line` }, author: { login: "octocat" } }));
  s.respond(reply([pr(1, "b"), pr(2)]), reply({ status: "ahead", total_commits: 25, commits }));
  await s.poller.cycle();
  const event = s.watcher.snapshot().events[0];
  assert.equal(event.alertType, "PR_UPDATED");
  assert.equal(event.beforeSha, sha("a"));
  assert.equal(event.source, "poll");
  assert.equal(event.forcePush, false);
  assert.equal(event.commitDetails.length, 5);
  assert.equal(event.commitDetails[0].message.length, 100);
  assert.equal(event.truncated, true);
  const text = s.sent.at(-1).message.interactive_message.elements[1].description.text;
  assert.match(s.sent[0].message.interactive_message.elements[1].description.text, /\(draft\)/);
  assert.match(text, /… và 20 commit khác/);
  assert.match(text, /👤 author/);
  assert.doesNotMatch(text, /second line/);
  const { headers, signal, redirect } = s.calls[0].config;
  assert.equal(headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(headers.Accept, "application/vnd.github+json");
  assert.equal(headers["X-GitHub-Api-Version"], "2022-11-28");
  assert.equal(headers["User-Agent"], "craftland-duck-pr-poller");
  assert.ok(signal instanceof AbortSignal);
  assert.equal(redirect, "error");
  assert.match(s.calls[0].url, /pulls\?state=open&per_page=100&sort=created&direction=desc$/);
});

for (const comparison of ["diverged", "behind", "404"]) {
  test(`force push detects compare ${comparison}`, async () => {
    const s = setup(); s.respond(reply([pr()])); await s.poller.cycle();
    s.respond(reply([pr(1, "b")]), comparison === "404" ? reply({}, 404) : reply({ status: comparison, commits: [] }));
    if (comparison === "404") s.respond(reply([{ sha: sha("b"), commit: { message: "force" } }]));
    await s.poller.cycle();
    assert.equal(s.watcher.snapshot().events[0].forcePush, true);
    assert.match(s.sent[0].message.interactive_message.elements[1].description.text, /force push/);
  });
}

test("closed PR is deleted and reopening is a fresh PR_OPENED", async (t) => {
  const path = withTemp(t), s = setup({ path });
  s.respond(reply([pr()])); await s.poller.cycle();
  s.respond(reply([])); await s.poller.cycle();
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).repos["o/r"].prs, {});
  s.respond(reply([pr()])); await s.poller.cycle();
  assert.equal(s.watcher.snapshot().events[0].alertType, "PR_OPENED");
});

test("ETag conditional 304 skips further calls", async () => {
  const s = setup(); s.respond(reply([pr()], 200, { etag: '"v1"' })); await s.poller.cycle();
  s.respond(reply(null, 304)); await s.poller.cycle();
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[1].config.headers["If-None-Match"], '"v1"');
  assert.equal(s.sent.length, 0);
});

test("pagination stops at three pages and truncation preserves unseen cursors", async (t) => {
  const path = withTemp(t), s = setup({ path });
  s.respond(reply([pr(9)])); await s.poller.cycle();
  for (let page = 1; page <= 3; page++) s.respond(reply([pr(page)], 200, { link: `<https://api.github.com/repos/o/r/pulls?page=${page + 1}>; rel="next"` }));
  await s.poller.cycle();
  assert.equal(s.calls.length, 4);
  assert.equal(s.poller.repoStatus("o/r").truncated, true);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).repos["o/r"].prs[9], sha("a"));
});

test("failed send retains one event, backs off, then advances stored heads on recovery", async (t) => {
  const path = withTemp(t), s = setup({ path });
  s.respond(reply([pr()])); await s.poller.cycle();
  s.fail(true);
  s.respond(reply([pr(1, "b")]), reply({ status: "ahead", commits: [] })); await s.poller.cycle();
  const event = s.watcher.snapshot().events[0], id = event.id;
  assert.equal(JSON.parse(readFileSync(path, "utf8")).repos["o/r"].prs[1], sha("a"));
  assert.equal(event.attempts, 1);
  s.respond(reply([pr(1, "b")])); await s.poller.cycle();
  assert.equal(event.attempts, 1);
  s.advance(30000); s.fail(false);
  await s.watcher.retryAlerts();
  assert.equal(JSON.parse(readFileSync(path, "utf8")).repos["o/r"].prs[1], sha("b"));
  s.respond(reply([pr(1, "b")])); await s.poller.cycle();
  assert.equal(s.sent.length, 1);
  assert.equal(s.watcher.snapshot().events.length, 1);
  assert.equal(event.id, id); assert.equal(event.attempts, 2); assert.equal(event.alertStatus, "sent");
  assert.doesNotMatch(JSON.stringify([s.watcher.snapshot(), s.packets, s.logs]), new RegExp(TOKEN));
});

test("give-up advances the persisted head even without another GitHub poll", async (t) => {
  const path = withTemp(t), s = setup({ path });
  s.respond(reply([pr()])); await s.poller.cycle(); s.fail(true);
  s.respond(reply([pr(1, "b")]), reply({ status: "ahead", commits: [] })); await s.poller.cycle();
  s.advance(86400000); await s.watcher.retryAlerts();
  assert.equal(s.watcher.snapshot().events[0].alertStatus, "given_up");
  assert.equal(JSON.parse(readFileSync(path, "utf8")).repos["o/r"].prs[1], sha("b"));
});

test("unconfigured sends baseline and advance without compare calls, events or recovery backlog", async (t) => {
  const path = withTemp(t), s = setup({ path }); s.configured(false);
  s.respond(reply([pr()])); await s.poller.cycle();
  s.respond(reply([pr(1, "b"), pr(2)])); await s.poller.cycle();
  assert.equal(s.calls.length, 2);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).repos["o/r"].prs[1], sha("b"));
  assert.equal(s.watcher.snapshot().events.length, 0);
  assert.equal(s.watcher.status().alertWarning, "Chưa cấu hình gửi alert");
  s.configured(true); s.respond(reply([pr(1, "b"), pr(2)])); await s.poller.cycle();
  assert.equal(s.sent.length, 0);
  s.respond(reply([pr(1, "c"), pr(2)]), reply({ status: "ahead", commits: [] })); await s.poller.cycle();
  assert.equal(s.sent.length, 1);
});

test("webhook and polling share successful and in-flight alert dedupe", async () => {
  const s = setup(); s.respond(reply([])); await s.poller.cycle();
  const payload = { action: "opened", number: 1, repository: { full_name: "o/r" }, pull_request: pr() };
  const rawBody = Buffer.from(JSON.stringify(payload));
  const result = s.watcher.handleDelivery({ rawBody, headers: { "content-type": "application/json", "x-github-event": "pull_request",
    "x-github-delivery": "one", "x-hub-signature-256": `sha256=${createHmac("sha256", "fake-secret").update(rawBody).digest("hex")}` } });
  s.respond(reply([pr()])); await s.poller.cycle(); await result.done;
  assert.equal(s.sent.length, 1);
  assert.equal(s.watcher.snapshot().events[0].alertStatus, "sent");
  assert.equal(s.watcher.snapshot().events[0].source, "webhook");
  assert.equal(s.watcher.snapshot().events.length, 1);
});

test("401 invalidates token, halts all repos and scheduled polling until restart", async () => {
  const s = setup({ registry: createGithubRepoRegistry({ seeds: "o/r,o/second" }) });
  s.poller.start(); s.respond(reply({ message: TOKEN }, 401)); await s.timers[0].fn();
  assert.equal(s.timers.length, 2);
  assert.equal(s.cleared[0], s.timers[1]);
  assert.equal(s.poller.status().nextPollAt, null);
  assert.equal(s.poller.status().invalidToken, true);
  assert.match(s.poller.status().error, /không hợp lệ hoặc đã hết hạn/);
  assert.equal(await s.poller.cycle(), false);
  assert.equal(s.calls.length, 1);
  assert.doesNotMatch(JSON.stringify(s.watcher.snapshot()), new RegExp(TOKEN));
});

for (const kind of ["reset", "retry-seconds", "retry-date"]) {
  test(`rate limit ${kind} pauses all repos until deadline plus five seconds`, async () => {
    const registry = createGithubRepoRegistry({ seeds: "o/r,o/second" }), s = setup({ registry });
    const until = Date.parse("2026-11-27T00:02:00Z");
    const headers = kind === "reset" ? { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(until / 1000) }
      : { "retry-after": kind === "retry-seconds" ? "120" : new Date(until).toUTCString() };
    s.respond(reply({}, kind === "reset" ? 403 : 429, headers)); await s.poller.cycle();
    assert.equal(s.poller.status().pausedUntil, "2026-11-27T00:02:05.000Z");
    assert.match(s.poller.status().error, /Bị giới hạn GitHub API đến 07:02/);
    assert.equal(await s.poller.cycle(), false);
    assert.equal(s.calls.length, 1);
    s.advance(125000); s.respond(reply([]), reply([])); await s.poller.cycle();
    assert.equal(s.calls.length, 3);
  });
}

for (const kind of [404, 500, "network"]) {
  test(`${kind} error stays per repo and next repo still runs`, async () => {
    const s = setup({ registry: createGithubRepoRegistry({ seeds: "o/r,o/second" }) });
    s.respond(kind === "network" ? () => { throw new Error(TOKEN); } : reply({ message: TOKEN }, kind), reply([]));
    await s.poller.cycle();
    assert.equal(s.calls.length, 2);
    assert.equal(s.poller.repoStatus("o/second").initialized, true);
    assert.ok(s.poller.repoStatus("o/r").lastError);
    if (kind === 404) assert.match(s.poller.repoStatus("o/r").lastError, /Không truy cập được repo/);
    assert.doesNotMatch(JSON.stringify([s.watcher.snapshot(), s.logs, s.packets]), new RegExp(TOKEN));
    s.respond(reply([]), reply([])); await s.poller.cycle();
    assert.equal(s.poller.repoStatus("o/r").lastError, "");
  });
}

test("overlapping cycle is skipped; repos run sequentially; timers are injected and stoppable", async () => {
  const s = setup({ intervalSeconds: 2, registry: createGithubRepoRegistry({ seeds: "o/r,o/second" }) });
  let finish;
  s.respond(() => new Promise((resolve) => { finish = resolve; }), reply([]));
  s.poller.start(); assert.equal(s.timers[0].delay, 10000);
  const first = s.timers[0].fn();
  assert.equal(await s.poller.cycle(), false);
  assert.equal(s.calls.length, 1);
  await s.timers[1].fn();
  assert.equal(s.calls.length, 1);
  finish(reply([])); await first;
  assert.equal(s.calls.length, 2);
  assert.equal(s.timers[1].delay, 30000);
  s.poller.stop(); assert.equal(s.poller.status().nextPollAt, null);
  assert.equal(s.cleared[0], s.timers[2]);
  assert.equal(setup({ intervalSeconds: 9999 }).poller.status().intervalSeconds, 3600);
  assert.equal(setup({ intervalSeconds: 0 }).poller.status().intervalSeconds, 30);
  assert.equal(setup({ intervalSeconds: "invalid" }).poller.status().intervalSeconds, 30);
  const disabled = setup({ token: "" }); disabled.poller.start();
  assert.equal(disabled.timers.length, 0); assert.equal(await disabled.poller.cycle(), false);
});

test("state survives a new instance without another baseline", async (t) => {
  const path = withTemp(t), first = setup({ path });
  first.respond(reply([pr()])); await first.poller.cycle();
  const second = setup({ path }); second.respond(reply([pr(), pr(2)])); await second.poller.cycle();
  assert.equal(second.sent.length, 1);
  assert.equal(second.watcher.snapshot().events[0].number, 2);
});

test("webhook-only registration never writes an existing poll state file", async (t) => {
  const path = withTemp(t);
  const original = '{"repos":{"o/r":{"initialized":true,"prs":{"1":"aaaaaaaa"}}}}';
  writeFileSync(path, original);
  const s = setup({ token: "", path });
  assert.equal((await s.watcher.addRepo("o/other")).ok, true);
  assert.equal((await s.watcher.removeRepo("o/other")).ok, true);
  assert.equal(readFileSync(path, "utf8"), original);
});

test("unreadable or malformed state is not overwritten and resumes only after repair", async (t) => {
  const path = withTemp(t);
  for (const content of ["{broken", '{"repos":{"o/r":{"initialized":true}}}']) {
    writeFileSync(path, content); const s = setup({ path });
    await s.poller.cycle(); assert.equal(s.calls.length, 0);
    assert.match(s.poller.status().error, /Không đọc được trạng thái/);
    assert.equal(readFileSync(path, "utf8"), content);
    writeFileSync(path, '{"repos":{}}'); s.respond(reply([pr()])); await s.poller.cycle();
    assert.equal(s.poller.status().error, ""); assert.equal(s.sent.length, 0);
  }
});

test("registration checks access and stores canonical names; seeds cannot be removed", async () => {
  const s = setup();
  assert.equal((await s.watcher.removeRepo("O/R")).status, 400);
  assert.equal(s.registry.list()[0].fromConfig, true);
  s.respond(reply({ full_name: "Owner/Canonical" }));
  assert.equal((await s.watcher.addRepo("owner/canonical")).repo.repo, "Owner/Canonical");
  assert.match(s.calls[0].url, /repos\/owner\/canonical$/);
  for (const status of [404, 401]) {
    s.respond(reply({ message: TOKEN }, status));
    const result = await s.watcher.addRepo("o/private");
    assert.equal(result.status, 400); assert.equal(s.registry.has("o/private"), false);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(TOKEN));
  }
});

test("pagination cannot send token to another origin or API path", async () => {
  for (const link of ["https://evil.invalid/steal", "https://api.github.com/outside"]) {
    const s = setup({ apiBaseUrl: "https://api.github.com/api/v3" });
    s.respond(reply([pr()], 200, { link: `<${link}>; rel="next"` })); await s.poller.cycle();
    assert.equal(s.calls.length, 1); assert.match(s.poller.repoStatus("o/r").lastError, /phân trang/);
  }
});

test("upstream text cannot echo token into events or outbound cards", async () => {
  const s = setup(); s.respond(reply([])); await s.poller.cycle();
  s.respond(reply([pr(1, "a", { title: TOKEN, user: { login: TOKEN } })])); await s.poller.cycle();
  assert.doesNotMatch(JSON.stringify([s.watcher.snapshot(), s.sent, s.packets, s.logs]), new RegExp(TOKEN));
  assert.match(JSON.stringify(s.sent), /redacted/);
});

test("re-registering a removed repo creates a fresh silent baseline", async () => {
  const registry = createGithubRepoRegistry(); registry.add("o/r");
  const s = setup({ registry }); s.respond(reply([pr()])); await s.poller.cycle();
  assert.equal((await s.watcher.removeRepo("o/r")).ok, true);
  assert.equal(s.poller.repoStatus("o/r").initialized, false);
  s.respond(reply({ full_name: "o/r" })); assert.equal((await s.watcher.addRepo("o/r")).ok, true);
  s.respond(reply([pr(1, "b"), pr(2)])); await s.poller.cycle();
  assert.equal(s.sent.length, 0);
});

test("server wiring selects modes, awaits registration checks and stops injected scheduler on SIGINT and SIGTERM", async () => {
  const source = readFileSync("server.js", "utf8");
  const wiring = source.slice(source.indexOf("// GitHub PR alerts use"), source.indexOf("const maxMessages ="));
  const route = source.slice(source.indexOf('  if ((request.method === "POST" || request.method === "DELETE") && pathname === "/api/github/repos")'), source.indexOf('  if (request.method === "POST" && pathname === "/api/github/test-alert")'));
  for (const mode of ["disabled", "webhook", "polling", "both"]) {
    const logs = [], timers = [], cleared = [], calls = [];
    let response = reply({ full_name: "Owner/Repo" });
    const globals = {
      runtimeEnv: {}, googleTokenProvider: {}, GithubSheetsClient: class {},
      createGithubSettings: () => ({ getGroupId: () => "group", status: () => ({}), ensureLoaded: async () => true }),
      root: "/offline", resolve: (...parts) => parts.join("/"),
      process: { env: {
        ...(["webhook", "both"].includes(mode) ? { GITHUB_WEBHOOK_SECRET: "offline-secret" } : {}),
        ...(["polling", "both"].includes(mode) ? { GITHUB_TOKEN: TOKEN } : {}),
        GITHUB_WATCH_REPOS: "o/seed", GITHUB_ALERT_SEATALK_GROUP_ID: "group", GITHUB_SEATALK_ACCESS_TOKEN: "offline-seatalk",
      } },
      console: { info: (...args) => logs.push(args), log() {} }, broadcast() {},
      createGithubRepoRegistry: (options) => createGithubRepoRegistry({ seeds: options.seeds }),
      createGithubWatcher,
      createGithubPoller: (options) => createGithubPoller({ ...options, path: undefined,
        fetchImpl: async (url) => { calls.push(url); return response; },
        now: () => new Date("2026-11-27T00:00:00Z"),
        setTimer: (fn, delay) => { const timer = { fn, delay }; timers.push(timer); return timer; },
        clearTimer: (timer) => cleared.push(timer),
      }),
      SeaTalkClient: class { isConfigured() { return true; } },
    };
    const api = runInNewContext(wiring + "\n({ githubWatcher, githubPoller })", globals);
    assert.match(JSON.stringify(logs), new RegExp(`GitHub PR alerts: ${mode === "both" ? "webhook \\+ polling" : mode}`));
    const enabled = ["polling", "both"].includes(mode);
    assert.equal(api.githubWatcher.status().pollingConfigured, enabled);
    const request = async (method, repo) => {
      let result;
      await runInNewContext(`(async () => { ${route} })()`, {
        githubWatcher: api.githubWatcher, request: { method, auth: { email: "owner@example.com" } },
        pathname: "/api/github/repos", response: {}, readRequestBody: async () => Buffer.from(JSON.stringify({ repo })),
        sendJson: (_, code, body) => { result = { code, body }; },
      });
      return result;
    };
    const added = await request("POST", "owner/repo");
    assert.equal(added.code, 200);
    assert.equal(added.body.repo.repo, enabled ? "Owner/Repo" : "owner/repo");
    assert.equal(calls.length, enabled ? 1 : 0);
    assert.equal((await request("DELETE", "o/seed")).code, 400);
    if (enabled) {
      response = reply({}, 404);
      assert.equal((await request("POST", "o/private")).code, 400);
      assert.equal(api.githubWatcher.status().repos.some((entry) => entry.repo === "o/private"), false);
    }
    api.githubPoller.start();
    assert.equal(timers.length, enabled ? 1 : 0);
    const signals = new Map();
    runInNewContext(source.slice(source.indexOf('process.on("SIGINT"')), {
      githubPoller: api.githubPoller, githubWatcher: api.githubWatcher,
      process: { on: (signal, handler) => { signals.set(signal, handler); }, exit: (code) => assert.equal(code, 0) },
      server: { close: (done) => done() },
    });
    assert.deepEqual([...signals.keys()], ["SIGINT", "SIGTERM"]);
    signals.get("SIGINT")();
    signals.get("SIGTERM")();
    assert.equal(api.githubPoller.status().nextPollAt, null);
    assert.equal(cleared[0], timers[0]);
    assert.doesNotMatch(JSON.stringify([logs, api.githubWatcher.snapshot()]), new RegExp(TOKEN));
  }
});


test("30 second default and budget warning follow registry changes without changing interval", () => {
  const registry = createGithubRepoRegistry();
  const warnings = [];
  const s = setup({ registry, log: { warn: (message) => warnings.push(message) } });
  assert.equal(s.poller.status().intervalSeconds, 30);
  for (let i = 0; i < 26; i++) registry.add(`o/r${i}`);
  assert.equal(s.poller.status().estimatedRequestsPerHour, 3120);
  assert.match(s.poller.status().budgetWarning, /26 repo × 30 giây/);
  assert.equal(warnings.length, 1);
  registry.remove("o/r25");
  assert.equal(s.poller.status().budgetWarning, "");
  assert.equal(setup({ intervalSeconds: "" }).poller.status().intervalSeconds, 30);
});

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { runInNewContext } from "node:vm";
import { createGithubSettings, validGroupId } from "../src/github-settings.js";
import { GithubSheetsClient } from "../src/github-sheets.js";
import { createGithubWatcher } from "../src/github-watch.js";
import { createGithubRepoRegistry } from "../src/github-repos.js";
import { authorizeRequest, isSameOrigin } from "../src/access-control.js";

function fileSettings(t) {
  const dir = mkdtempSync(join(tmpdir(), "github-settings-test-"));
  t.after(() => {
    assert.ok(resolve(dir).startsWith(resolve(tmpdir()) + sep));
    rmSync(dir, { recursive: true, force: true });
  });
  const path = join(dir, "settings.json");
  const options = { path, envGroupId: "env-group", now: () => new Date("2026-11-27T00:00:00Z") };
  return { path, options, settings: createGithubSettings(options) };
}

test("settings validate type, trimmed length and alphabet; file persists audit fields and clears to env", async (t) => {
  const { path, options, settings } = fileSettings(t);
  for (const value of [undefined, null, 123, {}, [], "a".repeat(129), "a b", "a/b", "<script>", "a\nb"]) {
    assert.equal(validGroupId(value), false);
    assert.equal((await settings.save(value)).status, 400);
  }
  assert.equal((await settings.save("  web_group-1  ", { updatedBy: "owner@example.com" })).ok, true);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { groupId: "web_group-1", updatedBy: "owner@example.com", updatedAt: "2026-11-27T00:00:00.000Z" });
  const restart = createGithubSettings(options); await restart.ensureLoaded();
  assert.equal(restart.getGroupId(), "web_group-1");
  assert.equal(restart.status().groupId, "Đã cấu hình");
  assert.equal(restart.status({ owner: true }).groupId, "web_group-1");
  assert.equal(restart.status().groupSource, "Website (file local)");
  assert.equal((await restart.save(" ")).groupId, "env-group");
  assert.equal(restart.status().groupSource, "Biến môi trường");
  writeFileSync(path, "{broken");
  const broken = createGithubSettings(options);
  assert.equal(await broken.ensureLoaded(), false);
  assert.equal(broken.getGroupId(), "env-group");
  assert.equal((await broken.save("new")).status, 503);
  assert.equal(readFileSync(path, "utf8"), "{broken");
});

test("Sheet settings share transport/queue, preserve other keys, use RAW A:D without headers and survive restart", async () => {
  const rows = [["other_key", "keep"]], calls = [];
  let failRead = false, failWrite = false;
  const sheets = new GithubSheetsClient({ spreadsheetId: "offline", tokenProvider: { isConfigured: () => true, getAccessToken: async () => "fixture" },
    fetchImpl: async (url, options) => {
      const range = decodeURIComponent(new URL(url).pathname.split("/values/")[1]);
      calls.push({ range, method: options.method });
      if (!options.method) {
        if (failRead) throw new Error("private-upstream-token");
        return Response.json({ values: rows });
      }
      if (failWrite) throw new Error("private-upstream-token");
      assert.match(url, /valueInputOption=RAW/);
      rows[1] = JSON.parse(options.body).values[0];
      return Response.json({});
    } });
  const options = { sheets, sheetName: "Owner's Settings", envGroupId: "env" };
  const settings = createGithubSettings(options);
  failRead = true;
  assert.equal((await settings.save("web")).status, 503);
  assert.equal(settings.getGroupId(), "env");
  assert.ok(calls.every((call) => !call.method));
  assert.doesNotMatch(JSON.stringify(settings.status()), /private-upstream/);
  failRead = false;
  assert.equal((await settings.save("web", { updatedBy: "=literal" })).ok, true);
  assert.equal(rows[0][1], "keep");
  assert.equal(rows[1][0], "alert_group_id"); assert.equal(rows[1][2], "=literal");
  assert.equal(calls.at(-1).range, "'Owner''s Settings'!A3:D3");
  const restart = createGithubSettings(options); await restart.ensureLoaded();
  assert.equal(restart.getGroupId(), "web"); assert.equal(restart.status().groupSource, "Website (Google Sheet)");
  failWrite = true;
  assert.equal((await restart.save("failed")).status, 502);
  assert.equal(restart.getGroupId(), "web");
  failWrite = false; assert.equal((await restart.save("")).groupId, "env");
  rows.push(["alert_group_id", "duplicate"]);
  const invalid = createGithubSettings(options);
  assert.equal(await invalid.ensureLoaded(), false);
  assert.equal((await invalid.save("new")).status, 503);
});

test("settings load before first send and pending retries read the new group without replaying sent alerts", async () => {
  let release, current = "env", loaded = false, time = 0, fail = true;
  const groups = [], packets = [];
  const loading = new Promise((resolve) => { release = () => { current = "sheet"; loaded = true; resolve(); }; });
  const settings = { ensureLoaded: () => loading, status: () => ({ groupId: "Đã cấu hình" }) };
  const watcher = createGithubWatcher({ settings, getGroupId: () => current, registry: createGithubRepoRegistry(),
    now: () => new Date(time), setTimer: () => ({}), clearTimer() {}, log: { error() {} },
    broadcast: (packet) => packets.push(packet), seatalk: { isConfigured: () => true, sendGroupChat: async (group) => {
      assert.equal(loaded, true); groups.push(group); if (fail) throw new Error(); return {};
    } } });
  const alert = { id: "one", type: "PR_OPENED", repo: "o/r", number: 1 };
  const send = watcher.recordAlert(alert);
  assert.equal(groups.length, 0); release(); await send;
  current = "changed"; fail = false; time = 30000;
  await watcher.retryAlerts();
  assert.deepEqual(groups, ["sheet", "changed"]);
  current = "another"; await watcher.retryAlerts(); await watcher.recordAlert({ ...alert, id: "two" });
  assert.deepEqual(groups, ["sheet", "changed", "another"]);
  assert.doesNotMatch(JSON.stringify(packets), /sheet|changed|another/);
  watcher.stop();
});

test("actual HTTP handler enforces settings roles, origin, JSON validation and owner-only ID exposure", async (t) => {
  const { settings } = fileSettings(t);
  const source = readFileSync("server.js", "utf8");
  const handlerSource = source.slice(source.indexOf("const server = createServer("), source.indexOf("server.listen("));
  for (const role of [null, "viewer", "owner"]) {
    let handler;
    const globals = {
      URL, Buffer, authDisabled: false, githubSettings: settings,
      githubWatcher: { snapshot: () => settings.status(), publishRepos() {} },
      createServer: (callback) => { handler = callback; return {}; },
      authorizeRequest, getHeader: (req, key) => req.headers[key] || "",
      hasInvalidOrigin: (req) => !isSameOrigin(req.headers.origin, req.headers.host),
      resolveRequestRole: (req) => { req.auth = { email: "owner@example.com" }; return role; },
      readRequestBody: async (req) => Buffer.from(req.body),
      sendJson: (res, code, body) => { Object.assign(res, { code, body }); },
    };
    runInNewContext(handlerSource, globals);
    const request = async (method, body, origin = "http://localhost") => {
      const response = {};
      await handler({ method, url: "/api/github" + (method === "PUT" ? "/settings" : ""), headers: { host: "localhost", origin }, body }, response);
      return response;
    };
    assert.equal((await request("PUT", '{"groupId":"web"}', "http://evil.test")).code, 403);
    assert.equal((await request("PUT", '{"groupId":"web"}')).code, role === "owner" ? 200 : role ? 403 : 401);
    const status = await request("GET");
    assert.equal(status.code, role ? 200 : 401);
    if (role) assert.equal(status.body.groupId, role === "owner" ? "web" : "Đã cấu hình");
    if (role === "owner") {
      for (const body of ["{", "null", "{}", '{"groupId":42}', '{"groupId":"bad / id"}']) assert.equal((await request("PUT", body)).code, 400);
      const cleared = await request("PUT", '{"groupId":""}');
      assert.equal(cleared.body.groupId, "env-group"); assert.equal(cleared.body.groupSource, "Biến môi trường");
    }
  }
});

test("server startup waits for settings and registry before starting the first poll", async () => {
  const source = readFileSync("server.js", "utf8");
  const code = source.slice(source.indexOf("server.listen("), source.indexOf('process.on("SIGINT"'));
  let callback, releaseSettings, releaseRegistry, started = 0;
  const settings = new Promise((resolve) => { releaseSettings = resolve; });
  const registry = new Promise((resolve) => { releaseRegistry = resolve; });
  runInNewContext(code, {
    port: 0, host: "127.0.0.1", signingSecret: "", shuttingDown: false,
    console: { log() {} }, process: { env: {} },
    server: { listen: (_, __, fn) => { callback = fn; } },
    githubRegistry: { ensureLoaded: () => registry }, githubSettings: { ensureLoaded: () => settings },
    githubWatcher: { publishRepos() {} }, githubPoller: { start: () => { started++; } },
  });
  const startup = callback();
  releaseRegistry(); await Promise.resolve(); await Promise.resolve();
  assert.equal(started, 0);
  releaseSettings(); await startup;
  assert.equal(started, 1);
});

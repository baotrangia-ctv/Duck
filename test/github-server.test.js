import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { fork } from "node:child_process";
import { once } from "node:events";
import { cpSync, copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

test("GitHub HTTP alerts use their own app or token and never fall back to Tasks", { timeout: 30000 }, async () => {
  const authRequests = [];
  const messages = [];
  const fakeSeatalk = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/auth/app_access_token") {
      authRequests.push(body);
      response.end(JSON.stringify({ code: 0, app_access_token: "github-app-token", expire: Math.floor(Date.now() / 1000) + 7200 }));
    } else {
      messages.push({ body, authorization: request.headers.authorization });
      response.end(JSON.stringify({ code: 0, message_id: "fake-message" }));
    }
  });
  fakeSeatalk.listen(0, "127.0.0.1");
  await once(fakeSeatalk, "listening");
  try {
    for (const mode of ["app", "token", "missing"]) {
      authRequests.length = 0;
      messages.length = 0;
      const root = mkdtempSync(join(tmpdir(), "duck-github-http-"));
      let child;
      try {
        for (const path of ["server.js", "package.json"]) copyFileSync(path, join(root, path));
        for (const path of ["src", "rules"]) cpSync(path, join(root, path), { recursive: true });
        // Report the OS-assigned port without changing production exports or logging.
        writeFileSync(join(root, "bootstrap.js"), `
import { Server } from "node:http";
const listen = Server.prototype.listen;
Server.prototype.listen = function (...args) {
  this.once("listening", () => process.send({ port: this.address().port }));
  return listen.apply(this, args);
};
await import("./server.js");
`);
        child = fork(join(root, "bootstrap.js"), [], {
          cwd: root,
          silent: true,
          env: {
            HOST: "127.0.0.1", PORT: "0", AUTH_DISABLED: "true", TASK_EXTRACTOR: "rules",
            AUTH_SESSION_SECRET: "offline-session-secret",
            TASKS_SEATALK_APP_ID: "tasks-app", TASKS_SEATALK_APP_SECRET: "tasks-secret",
            TASKS_SEATALK_ACCESS_TOKEN: "tasks-only-token",
            SEATALK_API_BASE_URL: `http://127.0.0.1:${fakeSeatalk.address().port}`,
            GITHUB_WEBHOOK_SECRET: "offline-github-secret", GITHUB_ALERT_SEATALK_GROUP_ID: "github-group",
            ...(mode === "app" ? { GITHUB_SEATALK_APP_ID: "github-app", GITHUB_SEATALK_APP_SECRET: "github-secret" } : {}),
            ...(mode === "token" ? { GITHUB_SEATALK_ACCESS_TOKEN: "github-only-token" } : {}),
          },
        });
        let logs = "";
        child.stdout.on("data", (chunk) => { logs += chunk; });
        child.stderr.on("data", (chunk) => { logs += chunk; });
        const [{ port }] = await Promise.race([
          once(child, "message"),
          once(child, "exit").then(() => { throw new Error(`Test server exited: ${logs}`); }),
          delay(10000, null, { ref: false }).then(() => { throw new Error(`Test server startup timed out: ${logs}`); }),
        ]);
        const origin = `http://127.0.0.1:${port}`;
        const post = (path, body, headers = {}) => fetch(origin + path, {
          method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
          signal: AbortSignal.timeout(5000),
        });
        let response = await fetch(origin + "/api/github");
        assert.equal((await response.json()).seatalkConfigured, mode !== "missing");
        response = await post("/api/github/test-alert");
        assert.equal(response.status, mode === "missing" ? 400 : 200);
        if (mode === "missing") assert.match((await response.json()).error, /GITHUB_SEATALK_APP_ID/);
        else {
          assert.equal((await response.json()).alertForm, "buttons");
          assert.match(messages[0].body.message.interactive_message.elements[0].title.text, /PR cập nhật/);
        }
        response = await post("/api/github/repos", { repo: "owner/repo" });
        assert.equal(response.status, 200);
        const payload = {
          action: "opened", number: 1, repository: { full_name: "owner/repo" },
          pull_request: { title: "Test PR", head: { sha: "a".repeat(40) } },
        };
        response = await post("/webhook/github", payload, {
          "X-GitHub-Event": "pull_request", "X-GitHub-Delivery": "offline-delivery",
          "X-Hub-Signature-256": `sha256=${createHmac("sha256", "offline-github-secret").update(JSON.stringify(payload)).digest("hex")}`,
        });
        assert.equal(response.status, 200);
        let latest;
        for (let attempt = 0; attempt < 50; attempt++) {
          latest = await (await fetch(origin + "/api/github")).json();
          if (["sent", "not_configured", "failed"].includes(latest.events[0]?.alertStatus)) break;
          await delay(20);
        }
        assert.equal(latest.events[0].alertStatus, mode === "missing" ? "not_configured" : "sent");
        if (mode === "missing") {
          assert.match(latest.events[0].alertError, /GITHUB_SEATALK_APP_ID/);
          assert.equal(messages.length, 0);
          assert.equal(authRequests.length, 0);
        } else {
          assert.equal(messages.length, 2);
          for (const message of messages) {
            assert.equal(message.body.group_id, "github-group");
            assert.equal(message.authorization, `Bearer ${mode === "app" ? "github-app-token" : "github-only-token"}`);
          }
          assert.deepEqual(authRequests, mode === "app" ? [{ app_id: "github-app", app_secret: "github-secret" }] : []);
        }
      } finally {
        if (child && child.exitCode === null) {
          const exited = once(child, "exit");
          child.kill();
          await exited;
        }
        const target = resolve(root);
        assert.ok(target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith("duck-github-http-"));
        rmSync(target, { recursive: true, force: true });
      }
    }
  } finally {
    fakeSeatalk.closeAllConnections();
    await new Promise((resolve) => fakeSeatalk.close(resolve));
  }
});

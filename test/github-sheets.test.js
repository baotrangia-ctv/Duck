import test from "node:test";
import assert from "node:assert/strict";
import { GithubSheetsClient, encodeHeads } from "../src/github-sheets.js";
import { createGithubRepoRegistry } from "../src/github-repos.js";
import { createGithubPoller } from "../src/github-poller.js";

const head = "a".repeat(40);
const row = (repo = "o/r", state = { initialized: true, prs: { 1: head } }) => [repo, "owner@example.com", "2026-11-27", JSON.stringify(state), "2026-11-27"];

function setup(rows = [row()], seeds = "") {
  const calls = [], polls = [], alerts = [];
  let readFailure = false, writeFailure = false, holdRead;
  const sheets = new GithubSheetsClient({ spreadsheetId: "offline-sheet", sheetName: "Owner's Repos",
    tokenProvider: { isConfigured: () => true, getAccessToken: async () => "offline-token" },
    fetchImpl: async (url, options) => {
      const range = decodeURIComponent(new URL(url).pathname.split("/values/")[1] || "");
      calls.push({ range, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
      if (!options.method) {
        if (holdRead) await holdRead;
        if (readFailure) throw new Error("secret upstream body");
        return Response.json({ values: structuredClone(rows) });
      }
      if (writeFailure) throw new Error("secret upstream body");
      if (range.includes(":append")) {
        rows.push(options.body ? JSON.parse(options.body).values[0] : []);
        return Response.json({ updates: { updatedRange: `'Owner''s Repos'!A${rows.length + 1}:E${rows.length + 1}` } });
      }
      if (range.endsWith(":clear")) rows.length = 0;
      else if (range.includes("!A2:")) rows.push(...JSON.parse(options.body).values);
      else if (/!D\d+:E\d+$/.test(range)) {
        const index = Number(range.match(/!D(\d+)/)[1]) - 2;
        [rows[index][3], rows[index][4]] = JSON.parse(options.body).values[0];
      }
      return Response.json({});
    } });
  const registry = createGithubRepoRegistry({ sheets, seeds, path: "must-never-read-local-file" });
  const poller = createGithubPoller({ registry, token: "offline-github", path: "must-never-write-local-state",
    watcher: { publishRepos() {}, recordAlert: async (alert) => { alerts.push(alert); return true; } },
    fetchImpl: async (url) => { polls.push(url); return Response.json([{ number: 1, title: "test", head: { sha: head }, base: {} }]); },
  });
  return { sheets, registry, poller, rows, calls, polls, alerts,
    failRead: (value) => { readFailure = value; }, failWrite: (value) => { writeFailure = value; },
    hold: (value) => { holdRead = value; } };
}

test("Sheet load completes before first GitHub request and restores heads without rebaseline", async () => {
  const s = setup();
  let release;
  s.hold(new Promise((resolve) => { release = resolve; }));
  const cycle = s.poller.cycle();
  await Promise.resolve(); await Promise.resolve();
  assert.equal(s.polls.length, 0);
  assert.equal(await s.poller.cycle(), false);
  release(); await cycle;
  assert.equal(s.polls.length, 1);
  assert.equal(s.poller.repoStatus("o/r").initialized, true);
  assert.equal(s.alerts.length, 0);
  assert.equal(s.calls.length, 1); // Poll timestamp alone never writes D:E.
  assert.equal(s.calls[0].range, "'Owner''s Repos'!A2:E");
  assert.match(s.registry.storage, /Google Sheet/);
});

test("read errors and partial invalid snapshots fail closed without polling or overwrites, then retry", async () => {
  const s = setup(); s.failRead(true);
  await s.poller.cycle();
  assert.equal(s.polls.length, 0);
  assert.match(s.registry.loadError, /Google Sheet/);
  assert.equal((await s.registry.add("o/new")).sheetWriteSucceeded, false);
  s.failRead(false); s.rows.push(row("o/bad", { initialized: true, prs: { invalid: "bad" } }));
  await s.poller.cycle();
  assert.equal(s.registry.list().length, 0);
  assert.equal(s.polls.length, 0);
  assert.ok(s.calls.every((call) => call.method === "GET"));
  s.rows.pop(); await s.poller.cycle();
  assert.equal(s.polls.length, 1);
  assert.equal(s.registry.loadError, "");
  assert.doesNotMatch(JSON.stringify(s.registry.list()), /secret/);
});

test("registration appends RAW rows, rejects failed append and removal rewrites a contiguous block without headers", async () => {
  const s = setup();
  const result = await s.registry.add("o/new", { addedBy: "=untrusted" });
  assert.equal(result.sheetWriteSucceeded, true);
  assert.equal(s.rows.length, 2);
  s.failWrite(true);
  assert.equal((await s.registry.add("o/failed")).ok, false);
  assert.equal(s.registry.has("o/failed"), false);
  s.failWrite(false);
  assert.equal((await s.registry.remove("o/r")).ok, true);
  assert.equal(s.rows.length, 1);
  assert.equal(s.rows[0][0], "o/new");
  assert.ok(s.calls.some((call) => call.range.endsWith("!A2:E:clear")));
  assert.ok(s.calls.some((call) => call.range.endsWith("!A2:E2")));
  assert.ok(!s.calls.some((call) => /!A1/.test(call.range)));
});

test("changed heads write D:E only, failed write preserves state and retries even with no new changes", async () => {
  const s = setup(); await s.poller.cycle();
  const states = s.registry.getStates();
  states["o/r"].prs[2] = "b".repeat(40);
  states["o/r"].lastPollAt = "2026-11-28";
  s.failWrite(true); await s.registry.saveStates(states);
  assert.match(s.registry.stateError("o/r"), /Không lưu/);
  assert.equal(s.registry.getStates()["o/r"].prs[2], "b".repeat(40));
  s.failWrite(false); await s.registry.saveStates(states);
  assert.equal(s.registry.stateError("o/r"), "");
  const writes = s.calls.filter((call) => call.method === "PUT");
  assert.equal(writes.length, 2);
  assert.equal(writes[1].range, "'Owner''s Repos'!D2:E2");
  states["o/r"].lastPollAt = "2026-11-29";
  await s.registry.saveStates(states);
  assert.equal(s.calls.filter((call) => call.method === "PUT").length, 2);
  const restart = createGithubRepoRegistry({ sheets: s.sheets }); await restart.ensureLoaded();
  assert.equal(restart.getStates()["o/r"].prs[2], "b".repeat(40));
});

test("failed remove rewrite keeps desired registry in memory and retries full block before head writes", async () => {
  const s = setup([row(), row("o/second")]); await s.registry.ensureLoaded();
  s.failWrite(true); assert.equal((await s.registry.remove("o/r")).ok, false);
  assert.equal(s.registry.has("o/second"), true);
  s.failWrite(false); await s.registry.saveStates(s.registry.getStates());
  assert.equal(s.rows.length, 1); assert.equal(s.rows[0][0], "o/second");
  assert.equal(s.registry.loadError, "");
});

test("seeds merge read-only without writing registrations or heads", async () => {
  const s = setup([], "o/r"); await s.poller.cycle();
  assert.equal(s.calls.length, 1);
  assert.equal(s.registry.list()[0].fromConfig, true);
  assert.equal((await s.registry.remove("o/r")).status, 400);
  assert.equal(s.rows.length, 0);
});

test("PR JSON stays under 40000 characters and drops oldest PR numbers with truncation flag", () => {
  const prs = Object.fromEntries(Array.from({ length: 2000 }, (_, index) => [index + 1, head]));
  const json = encodeHeads({ initialized: true, prs });
  assert.ok(json.length < 40000);
  assert.equal(JSON.parse(json).truncated, true);
  assert.equal(JSON.parse(json).prs[1], undefined);
  assert.equal(JSON.parse(json).prs[2000], head);
  assert.equal(Object.keys(prs).length, 2000);
});

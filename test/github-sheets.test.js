import test from "node:test";
import assert from "node:assert/strict";
import { GithubSheetsClient, encodeHeads } from "../src/github-sheets.js";
import { createGithubRepoRegistry } from "../src/github-repos.js";
import { createGithubPoller } from "../src/github-poller.js";

const head = "a".repeat(40);
const row = (repo = "o/r", state = { initialized: true, prs: { 1: head } }) => [repo, "owner@example.com", "2026-11-27", JSON.stringify(state), "2026-11-27"];

function setup(rows = [row()], seeds = "") {
  const calls = [], polls = [], alerts = [];
  let readFailure = false, writeFailure = false, clearFailure = false, holdRead;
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
      if (writeFailure || clearFailure && range.endsWith(":clear")) throw new Error("secret upstream body");
      if (range.includes(":append")) {
        rows.push(options.body ? JSON.parse(options.body).values[0] : []);
        return Response.json({ updates: { updatedRange: `'Owner''s Repos'!A${rows.length + 1}:E${rows.length + 1}` } });
      }
      if (range.endsWith(":clear")) rows.splice(Number(range.match(/!A(\d+)/)[1]) - 2);
      else if (range.includes("!A2:")) JSON.parse(options.body).values.forEach((row, index) => { rows[index] = row; });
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
    failClear: (value) => { clearFailure = value; },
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

test("read errors fail closed; invalid rows warn while valid repos continue polling", async () => {
  const s = setup(); s.failRead(true);
  await s.poller.cycle();
  assert.equal(s.polls.length, 0);
  assert.match(s.registry.loadError, /Google Sheet/);
  assert.equal((await s.registry.add("o/new")).sheetWriteSucceeded, false);
  s.failRead(false); s.rows.push(row("o/bad", { initialized: true, prs: { invalid: "bad" } }));
  await s.poller.cycle();
  assert.equal(s.registry.list().length, 1);
  assert.equal(s.polls.length, 1);
  assert.match(s.registry.warning, /3/);
  assert.equal((await s.registry.add("o/new")).status, 409);
  assert.equal((await s.registry.remove("o/r")).status, 409);
  assert.ok(s.calls.every((call) => call.method === "GET"));
  s.rows.pop(); await s.poller.cycle();
  assert.equal(s.polls.length, 2);
  assert.equal(s.registry.warning, "");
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
  assert.ok(s.calls.some((call) => call.range.endsWith("!A3:E:clear")));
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

test("blank rows are skipped, bad/duplicate rows retain row numbers and block mutations until repaired", async () => {
  const s = setup([row(), [], ["", " ", ""], row("o/r"), ["bad", "secret-row"], row("o/second")]);
  await s.poller.cycle();
  assert.deepEqual(s.registry.list().map((entry) => entry.repo), ["o/r", "o/second"]);
  assert.equal(s.polls.length, 2);
  assert.match(s.registry.warning, /5, 6/);
  assert.equal((await s.registry.remove("o/second")).status, 409);
  assert.equal((await s.registry.add("o/new")).status, 409);
  assert.ok(s.calls.every((call) => call.method === "GET"));
  assert.doesNotMatch(s.registry.warning, /secret-row/);
  const states = s.registry.getStates(); states["o/second"].prs[2] = "b".repeat(40);
  await s.registry.saveStates(states);
  assert.equal(s.calls.at(-1).range, "'Owner''s Repos'!D7:E7");
  s.rows[3] = []; s.rows[4] = [];
  assert.equal((await s.registry.add("o/new")).ok, true);
  assert.equal(s.registry.warning, "");
});

test("rewrite writes the full block before clearing only the tail, and failed writes never clear", async () => {
  const s = setup([row(), row("o/second"), row("o/third")]);
  await s.registry.ensureLoaded();
  s.failWrite(true);
  assert.equal((await s.registry.remove("o/r")).ok, false);
  assert.equal(s.rows.length, 3);
  assert.equal(s.calls.at(-1).method, "PUT");
  assert.ok(!s.calls.some((call) => call.range.endsWith(":clear")));
  const restart = createGithubRepoRegistry({ sheets: s.sheets }); await restart.ensureLoaded();
  assert.equal(restart.list().length, 3);
  s.failWrite(false); await s.registry.saveStates(s.registry.getStates());
  const operations = s.calls.filter((call) => call.method !== "GET").slice(-2);
  assert.deepEqual(operations.map((call) => call.method), ["PUT", "POST"]);
  assert.equal(operations[0].range, "'Owner''s Repos'!A2:E3");
  assert.equal(operations[1].range, "'Owner''s Repos'!A4:E:clear");
  assert.deepEqual(s.rows.map((entry) => entry[0]), ["o/second", "o/third"]);
  await s.registry.remove("o/second"); await s.registry.remove("o/third");
  assert.equal(s.rows.length, 0);
  assert.equal(s.calls.at(-1).range, "'Owner''s Repos'!A2:E:clear");
});

test("tail clear failure leaves full registrations on Sheet and retries the desired block safely", async () => {
  const s = setup([row(), row("o/second"), row("o/third")]);
  await s.registry.ensureLoaded(); s.failClear(true);
  assert.equal((await s.registry.remove("o/r")).ok, false);
  assert.deepEqual(s.rows.map((entry) => entry[0]), ["o/second", "o/third", "o/third"]);
  const restart = createGithubRepoRegistry({ sheets: s.sheets }); await restart.ensureLoaded();
  assert.deepEqual(restart.list().map((entry) => entry.repo), ["o/second", "o/third"]);
  assert.match(restart.warning, /4/);
  s.failClear(false); await s.registry.saveStates(s.registry.getStates());
  assert.deepEqual(s.rows.map((entry) => entry[0]), ["o/second", "o/third"]);
});

test("warning refresh preserves failed head writes and retries after the invalid row is repaired", async () => {
  const s = setup([row(), ["invalid"]]); await s.registry.ensureLoaded();
  const states = s.registry.getStates(); states["o/r"].prs[2] = "b".repeat(40);
  s.failWrite(true); await s.registry.saveStates(states);
  assert.match(s.registry.stateError("o/r"), /Không lưu/);
  s.failWrite(false); await s.registry.ensureLoaded();
  assert.equal(s.registry.getStates()["o/r"].prs[2], "b".repeat(40));
  await s.registry.saveStates(s.registry.getStates());
  assert.equal(JSON.parse(s.rows[0][3]).prs[2], "b".repeat(40));
  assert.equal(s.registry.stateError("o/r"), "");
});

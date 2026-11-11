import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createHash, timingSafeEqual } from "node:crypto";
import { createFeedbackFlow, shouldProcessFeedback } from "../src/feedback-flow.js";
import { createFeedbackExtractor } from "../src/feedback-extractor.js";
import { authorizeRequest, isSameOrigin } from "../src/access-control.js";

const source = readFileSync(new URL("../server.js", import.meta.url), "utf8");
function declaration(name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  const tail = source.slice(start);
  const end = tail.slice(1).search(/\n(?:async )?function /);
  return end < 0 ? tail : tail.slice(0, end + 1);
}

function setup(flowOptions = {}) {
  const messages = [], packets = [], sent = [], redrawn = [], writes = [];
  const context = {
    id: "feedback", enabled: true, signingSecret: "feedback-fake", writeEnabled: true,
    extractor: createFeedbackExtractor(),
    seatalk: { isConfigured: () => true, sendReply: async (target, card) => { sent.push({ target, card }); return { message_id: `card-${sent.length}` }; }, updateInteractiveMessage: async (id, card) => redrawn.push({ id, card }) },
    sheets: { isConfigured: () => true, isAuthorized: () => true, appendFeedback: async (draft) => { writes.push({ type: draft.type, name: draft.name }); return { no: writes.length, rowNumber: writes.length + 1 }; }, getStatus: () => ({ configured: true, authorized: true }), checkSheetAccess: async () => true },
  };
  const globals = {
    Buffer, createHash, timingSafeEqual, isSameOrigin, messages, maxMessages: 100,
    tasksBot: { id: "tasks", signingSecret: "tasks-fake", extractor: { configured: true, provider: "rules" } },
    feedbackBot: context, shouldProcessFeedback,
    broadcast: (packet) => packets.push(packet), console: { info() {} },
    readRequestBody: async (request) => request.body,
    sendJson: (response, status, data) => { response.status = status; response.data = data; },
    shouldProcessMessage: () => false, processTask: async () => {},
    parseConfirmationButtonValue: () => null,
    googleSheetsWriteEnabled: false, signingSecret: "tasks-fake", chatflowUrl: "", chatflowToken: "",
    taskExtractor: { provider: "rules", configured: true }, seatalk: context.seatalk, googleSheets: context.sheets,
  };
  const names = ["getHeader", "signaturesMatch", "toIsoTime", "parseSeaTalkEvent", "initialProcessingState", "addMessage", "findTaskRecord", "updateProcessing", "handleWebhook", "hasInvalidOrigin"];
  const api = runInNewContext(names.map(declaration).join("\n") + `\n({ ${names.join(",")} })`, globals);
  globals.feedbackFlow = createFeedbackFlow(context, { updateProcessing: api.updateProcessing, ...flowOptions });
  const routeSource = source.slice(source.indexOf("const server = createServer("), source.indexOf("server.listen("));
  const route = runInNewContext(routeSource + "\nserver", {
    ...globals, ...api, URL, authorizeRequest, isSameOrigin,
    createServer: (handler) => handler,
    resolveRequestRole: (request) => { request.auth = { role: request.role, email: "owner@example.com" }; return request.role; },
    authDisabled: false,
  });
  async function webhook(payload, { bot = context, secret = bot.signingSecret, signature = true } = {}) {
    const body = Buffer.from(JSON.stringify(payload));
    const response = {};
    const digest = createHash("sha256").update(Buffer.concat([body, Buffer.from(secret, "latin1")])).digest("hex");
    await api.handleWebhook({ body, headers: signature ? { signature: digest } : {} }, response, bot);
    // Detached webhook work is intentionally acknowledged before completion.
    await new Promise((resolve) => setImmediate(resolve));
    return response;
  }
  return { context, globals, api, route, webhook, messages, packets, sent, redrawn, writes };
}

const mention = (eventId = "same-id", text = "Lỗi giao diện") => ({ event_id: eventId, event_type: "new_mentioned_message_received_from_group_chat", event: { email: "User@Example.com", employee_code: "sender", group_id: "group", message: { message_id: "source", text: { content: text } } } });
const click = (value, email = "user@example.com", eventId = Math.random().toString()) => ({ event_id: eventId, event_type: "interactive_message_click", event: { button_value: value, clicker: { email } } });

test("feedback mention, type redraw and concurrent confirms append once, with fail-closed sender checks", async () => {
  const s = setup();
  await s.webhook(mention());
  await s.webhook(mention());
  assert.equal(s.sent.length, 1);
  const draft = [...s.globals.feedbackFlow.drafts.values()][0];
  await s.webhook(click(`fb:type:${draft.draftId}:FEATURE_REQUEST`, "other@example.com"));
  await s.webhook(click(`fb:confirm:${draft.draftId}`, ""));
  assert.equal(s.redrawn.length, 0);
  assert.equal(s.writes.length, 0);
  await s.webhook(click(`fb:type:${draft.draftId}:FEATURE_REQUEST`));
  assert.equal(s.redrawn[0].card.interactive_message.elements[2].button_group[2].text, "✓ FEATURE REQUEST");
  await Promise.all([s.webhook(click(`fb:confirm:${draft.draftId}`)), s.webhook(click(`fb:confirm:${draft.draftId}`))]);
  assert.deepEqual(s.writes, [{ type: "FEATURE REQUEST", name: "user@example.com" }]);
  assert.equal(draft.state, "written");
  assert.equal(s.redrawn.at(-1).card.interactive_message.elements.length, 2);
  assert.ok(s.packets.some((p) => p.type === "processing" && p.bot === "feedback"));
});

test("each webhook uses its own signing secret and deduplication namespace", async () => {
  const s = setup();
  assert.equal((await s.webhook(mention(), { secret: "tasks-fake" })).status, 401);
  assert.equal((await s.webhook(mention(), { bot: s.globals.tasksBot, secret: "feedback-fake" })).status, 401);
  assert.equal((await s.webhook(mention(), { signature: false })).status, 401);
  assert.equal((await s.webhook(mention())).status, 200);
  assert.equal((await s.webhook(mention(), { bot: s.globals.tasksBot })).status, 200);
  assert.equal(s.messages.filter((m) => m.id === "same-id").length, 2);
  assert.equal(s.api.findTaskRecord("same-id").bot, "tasks");
  const verified = await s.webhook({ event_type: "event_verification", event: { challenge: "fake" } }, { signature: false });
  assert.equal(verified.data.challenge, "fake");
});

test("feedback ignores thread events, asks for empty content, and demo performs no outbound work", async () => {
  const s = setup();
  const thread = mention(); thread.event_type = "new_message_received_from_thread";
  await s.webhook(thread);
  assert.equal(s.sent.length, 0);
  await s.webhook(mention("empty", ""));
  assert.match(s.sent[0].card.text.content, /nhập nội dung/);
  const demoRecord = { receivedAt: "2026-11-06T05:00:00Z", parsed: { kind: "message", eventType: "message_from_bot_subscriber", text: "Lỗi UI" } };
  await s.globals.feedbackFlow.processMessage(demoRecord, { skipSheet: true });
  assert.equal(s.sent.length, 1);
  assert.equal(s.writes.length, 0);
  assert.equal(s.globals.feedbackFlow.drafts.size, 0);
});

test("feedback gates reject missing email, paused, unconfigured and unauthorized Sheets", async () => {
  for (const expected of ["email", "paused", "not_configured", "auth_required", "failed"]) {
    const s = setup();
    if (expected === "paused") s.context.writeEnabled = false;
    if (expected === "not_configured") s.context.sheets.isConfigured = () => false;
    if (expected === "auth_required") s.context.sheets.isAuthorized = () => false;
    if (expected === "failed") s.context.sheets.appendFeedback = async () => { throw new Error("fake failure"); };
    const payload = mention();
    if (expected === "email") delete payload.event.email;
    await s.webhook(payload);
    const draft = [...s.globals.feedbackFlow.drafts.values()][0];
    const action = click(`fb:confirm:${draft.draftId}`);
    if (expected === "email") action.event.clicker = { employee_code: "sender" };
    await s.webhook(action);
    assert.equal(draft.record.processing.sheet.status, expected === "email" ? "failed" : expected);
    assert.equal(s.writes.length, 0);
  }
});

test("card failure after append keeps written state and allows redraw without another append", async () => {
  const s = setup();
  await s.webhook(mention());
  const draft = [...s.globals.feedbackFlow.drafts.values()][0];
  const update = s.context.seatalk.updateInteractiveMessage;
  s.context.seatalk.updateInteractiveMessage = async () => { throw new Error("fake redraw failure"); };
  await s.webhook(click(`fb:confirm:${draft.draftId}`));
  assert.equal(draft.state, "written");
  s.context.seatalk.updateInteractiveMessage = update;
  await s.webhook(click(`fb:confirm:${draft.draftId}`));
  assert.equal(s.writes.length, 1);
  assert.equal(draft.record.processing.confirmation.status, "confirmed");
});

test("HTTP feedback aliases return 503 when disabled while task callback still accepts verification", async () => {
  const s = setup(); s.context.enabled = false;
  for (const url of ["/feedback/callback", "/webhook/seatalk-feedback", "/callback"]) {
    const response = {};
    await s.route({ method: "POST", url, headers: { host: "localhost" }, body: Buffer.from('{"event_type":"event_verification","event":{"challenge":"fake"}}') }, response);
    assert.equal(response.status, url === "/callback" ? 200 : 503);
  }
  for (const role of [null, "viewer", "owner"]) {
    const response = {};
    await s.route({ method: "POST", url: "/api/feedback/test-message", role, headers: { host: "localhost" } }, response);
    assert.equal(response.status, role === "owner" ? 200 : role === "viewer" ? 403 : 401);
  }
  assert.equal(s.sent.length, 0);
  assert.equal(s.writes.length, 0);
  const response = {};
  await s.route({ method: "POST", url: "/api/feedback/test-message", role: "owner", headers: { host: "localhost", origin: "https://other.invalid" } }, response);
  assert.equal(response.status, 403);
});


test("message history caps each bot independently and keeps combined newest-first snapshots", async () => {
  for (const [quiet, busy] of [["feedback", "tasks"], ["tasks", "feedback"]]) {
    const s = setup();
    const contexts = { tasks: s.globals.tasksBot, feedback: s.context };
    const first = s.api.addMessage(mention("quiet"), undefined, contexts[quiet]).record;
    for (let i = 0; i < 105; i++) s.api.addMessage(mention(`busy-${i}`), undefined, contexts[busy]);
    assert.equal(s.messages.filter((r) => r.bot === busy).length, 100);
    assert.ok(s.messages.includes(first));
    assert.equal(s.messages[0].id, "busy-104");
    assert.equal(s.api.addMessage(mention("quiet"), undefined, contexts[quiet]).duplicate, true);
    s.api.updateProcessing(first, { sheet: { status: "written" } });
    assert.equal(s.messages.at(-1).processing.sheet.status, "written");
    const response = {};
    await s.route({ method: "GET", url: "/api/messages", role: "viewer", headers: { host: "localhost" } }, response);
    assert.equal(response.data.messages.length, 101);
    await s.route({ method: "DELETE", url: "/api/messages", role: "owner", headers: { host: "localhost" } }, {});
    assert.equal(s.messages.length, 0);
  }
});


test("feedback drafts expire on message and click activity and release records", async () => {
  let now = 0;
  const s = setup({ now: () => now });
  for (let i = 0; i < 5; i++) await s.webhook(mention(`draft-${i}`));
  const old = [...s.globals.feedbackFlow.drafts.values()];
  now = 24 * 60 * 60 * 1000;
  await s.webhook(click(`fb:confirm:${old[0].draftId}`));
  assert.equal(s.globals.feedbackFlow.drafts.size, 0);
  assert.ok(old.every((draft) => !draft.record));
  assert.match(s.sent.at(-1).card.text.content, /không còn tồn tại/);
  await s.webhook(mention("new"));
  const draft = [...s.globals.feedbackFlow.drafts.values()][0];
  await s.webhook(click(`fb:confirm:${draft.draftId}`));
  now += 9 * 60 * 1000;
  await s.webhook(click(`fb:confirm:${draft.draftId}`));
  assert.equal(s.writes.length, 1);
  assert.equal(s.globals.feedbackFlow.drafts.size, 1);
  now += 60 * 1000;
  await s.webhook(mention("after-retention"));
  assert.equal(s.globals.feedbackFlow.drafts.size, 1);
  assert.equal(draft.record, undefined);
  for (let i = 0; i < 10; i++) {
    now += 24 * 60 * 60 * 1000;
    await s.webhook(mention(`later-${i}`));
    assert.equal(s.globals.feedbackFlow.drafts.size, 1);
  }
});


test("feedback health exposes extractor fields without task names", async () => {
  const s = setup(), response = {};
  await s.route({ method: "GET", url: "/api/health", role: "viewer", headers: { host: "localhost" } }, response);
  assert.equal(response.data.feedback.extractor, "rules");
  assert.equal(response.data.feedback.extractionConfigured, true);
  assert.equal("taskExtractor" in response.data.feedback, false);
  assert.equal("taskExtractionConfigured" in response.data.feedback, false);
  assert.equal(response.data.taskExtractor, "rules");
});


test("duplicate confirmation card and dashboard record mention matching No values only when present", async () => {
  for (const duplicateOf of [[], [12, 15]]) {
    const s = setup();
    s.context.sheets.appendFeedback = async () => ({ no: 20, duplicateOf });
    await s.webhook(mention());
    const draft = [...s.globals.feedbackFlow.drafts.values()][0];
    await s.webhook(click(`fb:confirm:${draft.draftId}`));
    assert.deepEqual(draft.record.processing.sheet.duplicateOf, duplicateOf);
    const text = s.redrawn.at(-1).card.interactive_message.elements[1].description.text;
    assert.equal(text.includes("Có thể trùng với No 12, 15"), duplicateOf.length > 0);
  }
});

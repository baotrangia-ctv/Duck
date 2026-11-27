import test from "node:test";
import assert from "node:assert/strict";
import { buildGithubPrAlertMessage } from "../src/github-card.js";
import { createGithubWatcher } from "../src/github-watch.js";
import { createGithubRepoRegistry } from "../src/github-repos.js";
import { SeaTalkClient } from "../src/seatalk.js";

const alert = { id: "one", type: "PR_OPENED", repo: "o/r", number: 12, title: "Add feature", author: "author", sender: "pusher",
  url: "https://github.com/o/r/pull/12", headRef: "feature", baseRef: "main", beforeSha: "a".repeat(40), headSha: "b".repeat(40) };
const button = (text, path) => ({ element_type: "button", button: { button_type: "redirect", text, mobile_link: { type: "web", path }, desktop_link: { type: "web", path } } });

for (const [type, label] of [["PR_OPENED", "🆕 PR mới"], ["PR_REOPENED", "♻️ PR mở lại"]]) {
  test(`${type} exact JSON including draft and two redirect buttons`, () => {
    assert.deepEqual(buildGithubPrAlertMessage({ ...alert, type, draft: true }), {
      tag: "interactive_message", interactive_message: { elements: [
        { element_type: "title", title: { text: `${label} · o/r #12` } },
        { element_type: "description", description: { format: 1, text: "**Add feature** (draft)\n👤 author · feature → main" } },
        button("Xem PR", alert.url), button("Mở repo", "https://github.com/o/r"),
      ] },
    });
  });
}

test("updated exact card with force push and two commits uses first message lines", () => {
  const card = buildGithubPrAlertMessage({ ...alert, type: "PR_UPDATED", forcePush: true, commitTotal: 2,
    commitDetails: [{ sha: "b".repeat(40), message: "First\nignore" }, { sha: "c".repeat(40), message: "Second" }] });
  assert.deepEqual(card, { tag: "interactive_message", interactive_message: { elements: [
    { element_type: "title", title: { text: "🔄 PR cập nhật · o/r #12" } },
    { element_type: "description", description: { format: 1, text: "**Add feature**\n➕ 2 commit mới (force push):\n• bbbbbbb — First\n• ccccccc — Second\n👤 pusher · feature → main" } },
    button("Xem thay đổi", `https://github.com/o/r/compare/${alert.beforeSha}...${alert.headSha}`), button("Xem PR", alert.url),
  ] } });
});

test("unknown commit list uses SHA summary, unknown before uses files URL, and lists cap at five", () => {
  const message = buildGithubPrAlertMessage({ ...alert, type: "PR_UPDATED" });
  assert.equal(message.interactive_message.elements[1].description.text, "**Add feature**\n➕ Có commit mới (aaaaaaa → bbbbbbb)\n👤 pusher · feature → main");
  assert.equal(buildGithubPrAlertMessage({ ...alert, type: "PR_UPDATED", beforeSha: null }).interactive_message.elements[2].button.desktop_link.path, `${alert.url}/files`);
  const card = buildGithubPrAlertMessage({ ...alert, type: "PR_UPDATED", commitTotal: 8,
    commitDetails: Array.from({ length: 8 }, (_, index) => ({ sha: "a".repeat(40), message: `commit ${index}` })) });
  const description = card.interactive_message.elements[1].description.text;
  assert.match(description, /• … và 3 commit khác/);
  assert.doesNotMatch(description, /commit 5/);
});

test("untrusted text is collapsed, neutralized and bounded in both forms", () => {
  for (const buttons of [true, false]) {
    const card = buildGithubPrAlertMessage({ ...alert, type: "PR_UPDATED", repo: `o/${"r".repeat(150)}`, title: "**x**_[bad]`\n" + "T".repeat(200),
      author: "a".repeat(200), headRef: "b".repeat(200), baseRef: "c".repeat(200),
      commitDetails: Array.from({ length: 8 }, () => ({ sha: "a".repeat(40), message: "[x]_*`" + "m".repeat(120) })) }, { buttons });
    const [title, description] = card.interactive_message.elements;
    assert.ok(title.title.text.length <= 100); assert.ok(title.title.text.endsWith("… #12"));
    const text = description.description.text;
    assert.ok(text.length <= 1000);
    assert.ok(text.startsWith("**∗∗x∗∗＿［bad］ˋ "));
    assert.ok(text.split("\n")[0].length <= 124);
    assert.doesNotMatch(text.slice(2, text.indexOf("**", 2)), /[*_`\[\]]/);
    for (const line of text.split("\n").filter((line) => line.startsWith("• ") && line.includes(" — "))) assert.ok(line.split(" — ")[1].length <= 72);
    if (!buttons) assert.ok(text.endsWith(`🔗 ${alert.url}`));
  }
});

for (const url of ["http://github.com/o/r", "https://github.com.evil.test/o/r", "https://evil.test/", "javascript:alert(1)", "https://user:password@github.com/o/r", "https://github.com:444/o/r"]) {
  test(`unsafe button URL omitted: ${url}`, () => {
    const card = buildGithubPrAlertMessage({ ...alert, url });
    assert.equal(card.interactive_message.elements.length, 3); // Only the known repo URL remains.
    assert.equal(card.interactive_message.elements[2].button.text, "Mở repo");
    assert.doesNotMatch(buildGithubPrAlertMessage({ ...alert, url }, { buttons: false }).interactive_message.elements[1].description.text, /🔗/);
  });
}

function sender(error) {
  const sent = [], logs = [];
  let remaining = error ? 1 : 0;
  const watcher = createGithubWatcher({ registry: createGithubRepoRegistry(), groupId: "group", log: { error: (...args) => logs.push(args) },
    seatalk: { isConfigured: () => true, sendGroupChat: async (_, message) => {
      sent.push(message); if (remaining-- > 0) throw error;
      return { message_id: "sent" };
    } } });
  return { watcher, sent, logs };
}

for (const httpStatus of [200, 400]) {
  test(`API rejection HTTP ${httpStatus} falls back immediately and remembers rejection until restart`, async () => {
    const s = sender(Object.assign(new Error("upstream secret"), { httpStatus, code: 1003 }));
    assert.equal(await s.watcher.recordAlert(alert), true);
    assert.equal(s.sent.length, 2); assert.equal(s.sent[0].interactive_message.elements.length, 4);
    assert.equal(s.sent[1].interactive_message.elements.length, 2);
    assert.equal(s.watcher.snapshot().events[0].alertForm, "fallback");
    assert.equal((await s.watcher.sendTestAlert()).alertForm, "fallback");
    assert.equal(s.sent.length, 3); assert.equal(s.sent[2].interactive_message.elements.length, 2);
    assert.doesNotMatch(JSON.stringify(s.logs), /upstream secret/);
    assert.match(JSON.stringify(s.logs), /1003/);
  });
}

for (const props of [{}, { httpStatus: 500, code: 1003 }, { httpStatus: 400 }, { httpStatus: 400, code: 0 }]) {
  test(`network, server or non-API error never resends fallback: ${JSON.stringify(props)}`, async () => {
    const s = sender(Object.assign(new Error("secret"), props));
    assert.equal(await s.watcher.recordAlert(alert), false);
    assert.equal(s.sent.length, 1);
    assert.equal((await s.watcher.sendTestAlert()).alertForm, "buttons");
  });
}

test("test alert reports button form and sends an updated card with two commits", async () => {
  const s = sender();
  assert.deepEqual(await s.watcher.sendTestAlert(), { ok: true, alertForm: "buttons", requestedBy: "" });
  assert.equal(s.sent[0].interactive_message.elements.length, 4);
  assert.match(s.sent[0].interactive_message.elements[0].title.text, /PR cập nhật/);
  assert.match(s.sent[0].interactive_message.elements[1].description.text, /2 commit mới/);
});

test("SeaTalk request errors preserve existing message and expose HTTP status and API code", async () => {
  const client = new SeaTalkClient({ accessToken: "offline", fetchImpl: async () => Response.json({ code: 1003, message: "bad card" }, { status: 200 }) });
  await assert.rejects(client.request("/offline", {}), (error) => {
    assert.equal(error.message, "SeaTalk API lỗi: HTTP 200 bad card");
    assert.equal(error.httpStatus, 200); assert.equal(error.code, 1003); return true;
  });
});

test("test alert keeps requester in private diagnostics and never includes email in the group card", async () => {
  const messages = [], logs = [];
  const watcher = createGithubWatcher({ registry: createGithubRepoRegistry(), groupId: "group",
    log: { info: (...args) => logs.push(args) },
    seatalk: { isConfigured: () => true, sendGroupChat: async (_, message) => { messages.push(message); return {}; } } });
  const result = await watcher.sendTestAlert({ requestedBy: "owner@example.com" });
  assert.equal(result.requestedBy, "owner@example.com");
  assert.match(JSON.stringify(logs), /owner@example.com/);
  assert.match(JSON.stringify(messages), /Tin nhắn thử từ dashboard/);
  assert.doesNotMatch(JSON.stringify(messages), /owner@example.com/);
});

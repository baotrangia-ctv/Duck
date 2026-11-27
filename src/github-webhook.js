import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const ALERT_ACTIONS = new Map([
  ["opened", "PR_OPENED"],
  ["reopened", "PR_REOPENED"],
  ["synchronize", "PR_UPDATED"],
]);

const REPO_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

function normalizeRepoName(value) {
  let text = String(value || "").trim();
  const url = text.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+\/[^/\s?#]+)/i);
  if (url) text = url[1];
  text = text.replace(/\.git$/i, "").replace(/\/+$/, "");
  if (!REPO_PATTERN.test(text) || text.endsWith("/.") || text.endsWith("/..")) return null;
  return text;
}

function repoKey(value) {
  return String(value || "").trim().toLowerCase();
}

function verifyGithubSignature(secret, rawBody, header) {
  const received = String(header || "").trim();
  if (!secret || !/^sha256=[0-9a-fA-F]{64}$/.test(received)) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(rawBody).digest("hex"), "utf8");
  return timingSafeEqual(expected, Buffer.from(received.slice(7).toLowerCase(), "utf8"));
}

// Bounded insertion-ordered set; GitHub redeliveries reuse the delivery ID.
function createRecentSet(capacity = 1000) {
  const seen = new Set();
  return {
    has: (key) => seen.has(key),
    add(key) {
      if (!key) return;
      seen.delete(key);
      seen.add(key);
      while (seen.size > capacity) seen.delete(seen.values().next().value);
    },
    delete: (key) => seen.delete(key),
    get size() { return seen.size; },
  };
}

function text(value, limit = 300) {
  return typeof value === "string" ? value.slice(0, limit) : null;
}

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function sha(value) {
  return typeof value === "string" && /^[0-9a-f]{7,64}$/i.test(value) ? value.toLowerCase() : null;
}

function githubAlertId({ repo, number, type, headSha }) {
  return createHash("sha1").update(`${repoKey(repo)}|${number}|${type}|${headSha || ""}`, "utf8").digest("hex");
}

function describeDelivery(event, payload) {
  const body = object(payload);
  const pr = object(body.pull_request);
  const number = Number.isInteger(body.number) && body.number > 0 ? body.number
    : Number.isInteger(pr.number) && pr.number > 0 ? pr.number : null;
  return {
    event: text(event, 100) || "unknown",
    action: text(body.action, 80),
    repo: text(object(body.repository).full_name, 200),
    number,
    title: text(pr.title, 300),
    url: text(pr.html_url, 500),
    sender: text(object(body.sender).login, 100),
  };
}

function classifyGithubDelivery({ event, payload, isRegistered }) {
  const meta = describeDelivery(event, payload);
  if (meta.event === "ping") {
    if (!meta.repo) return { meta, status: "ping", reason: "no_repository" };
    return { meta, status: "ping", reason: isRegistered(meta.repo) ? null : "unregistered_repo" };
  }
  if (!meta.repo) return { meta, status: "ignored", reason: "missing_repository" };
  if (!isRegistered(meta.repo)) return { meta, status: "ignored", reason: "unregistered_repo" };
  if (meta.event !== "pull_request") return { meta, status: "ignored", reason: "unhandled_event" };
  const pr = object(payload.pull_request);
  if (!meta.number || !Object.keys(pr).length) return { meta, status: "ignored", reason: "missing_pull_request" };
  const type = ALERT_ACTIONS.get(meta.action);
  if (!type) return { meta, status: "ignored", reason: "unhandled_action" };

  const head = object(pr.head);
  const base = object(pr.base);
  const headSha = sha(head.sha) || sha(payload.after);
  const alert = {
    type,
    repo: meta.repo,
    number: meta.number,
    title: meta.title || "",
    url: meta.url || `https://github.com/${meta.repo}/pull/${meta.number}`,
    author: text(object(pr.user).login, 100),
    sender: meta.sender,
    draft: pr.draft === true,
    headRef: text(head.ref, 200),
    baseRef: text(base.ref, 200),
    headSha,
    beforeSha: type === "PR_UPDATED" ? sha(payload.before) : null,
    commits: Number.isInteger(pr.commits) && pr.commits >= 0 ? pr.commits : null,
  };
  alert.id = githubAlertId(alert);
  return { meta, status: "accepted", reason: null, alert };
}

export {
  classifyGithubDelivery,
  createRecentSet,
  githubAlertId,
  normalizeRepoName,
  repoKey,
  verifyGithubSignature,
};

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { classifyGithubDelivery, normalizeRepoName, repoKey } from "./github-webhook.js";

const INVALID_TOKEN = "GITHUB_TOKEN không hợp lệ hoặc đã hết hạn";
const NO_ACCESS = "Không truy cập được repo (sai tên hoặc token chưa được cấp quyền). Với token fine-grained, kiểm tra Resource owner, danh sách repo được chọn và phê duyệt của organization.";

function createGithubPoller({
  token = "", intervalSeconds = 30, path, apiBaseUrl = "https://api.github.com",
  registry, watcher, fetchImpl = globalThis.fetch, now = () => new Date(),
  setTimer = setTimeout, clearTimer = clearTimeout, log = console,
} = {}) {
  const enabled = Boolean(token);
  const seconds = intervalSeconds === "" || !Number.isFinite(Number(intervalSeconds)) ? 30 : Number(intervalSeconds);
  const intervalMs = Math.min(3600, Math.max(30, seconds)) * 1000;
  const base = new URL(apiBaseUrl.replace(/\/$/, "") + "/");
  let states = Object.create(null);
  let stateError = "";
  let invalidToken = false;
  let pausedUntil = 0;
  let running = false;
  let started = false;
  let timer;
  let nextPollAt = null;

  function load() {
    try {
      if (path && existsSync(path)) {
        const data = JSON.parse(readFileSync(path, "utf8"));
        if (!data?.repos || typeof data.repos !== "object" || Array.isArray(data.repos)) throw new Error();
        for (const entry of Object.values(data.repos)) {
          if (!entry || typeof entry.initialized !== "boolean" || !entry.prs || typeof entry.prs !== "object" || Array.isArray(entry.prs)) throw new Error();
        }
        states = Object.assign(Object.create(null), data.repos);
      }
      stateError = "";
    } catch {
      stateError = "Không đọc được trạng thái poll GitHub. Hãy sửa file trạng thái.";
    }
  }
  if (enabled && !registry.ensureLoaded) load();

  async function persist() {
    if (registry.saveStates) { await registry.saveStates(states); return; }
    if (!enabled || !path || stateError) return;
    try {
      mkdirSync(dirname(path), { recursive: true });
      const temp = `${path}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: 1, repos: states }, null, 2) + "\n", "utf8");
      renameSync(temp, path);
    } catch {
      stateError = "Không lưu được trạng thái poll GitHub. Hãy kiểm tra file trạng thái.";
    }
  }

  function pauseMessage() {
    const time = new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(pausedUntil));
    return `Bị giới hạn GitHub API đến ${time}`;
  }

  let budgetCount;
  function budget() {
    const count = registry.list().length;
    const estimate = count * 3600 / (intervalMs / 1000);
    const warning = estimate > 3000 ? `${count} repo × ${intervalMs / 1000} giây có thể vượt giới hạn GitHub API; nên tăng GITHUB_POLL_INTERVAL_SECONDS` : "";
    if (count !== budgetCount) {
      budgetCount = count;
      if (warning) log.warn?.(warning);
    }
    return { estimatedRequestsPerHour: estimate, budgetWarning: warning };
  }
  budget();

  function status() {
    return {
      intervalSeconds: intervalMs / 1000, nextPollAt, ...budget(),
      pausedUntil: pausedUntil > now().getTime() ? new Date(pausedUntil).toISOString() : null,
      error: invalidToken ? INVALID_TOKEN : stateError || (pausedUntil > now().getTime() ? pauseMessage() : ""),
      invalidToken, running,
    };
  }

  function repoStatus(repo) {
    const entry = states[repoKey(repo)];
    return { initialized: entry?.initialized || false, lastPollAt: entry?.lastPollAt || null,
      lastError: entry?.lastError || "", stateWarning: registry.stateError?.(repo) || "", truncated: entry?.truncated || false };
  }

  async function request(relative, { etag, allow404 = false } = {}) {
    const url = new URL(relative, base);
    // Never forward credentials to a pagination link on another origin or outside the API prefix.
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw new Error("Liên kết phân trang GitHub không hợp lệ.");
    let response;
    try {
      response = await fetchImpl(url.href, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "craftland-duck-pr-poller",
          ...(etag ? { "If-None-Match": etag } : {}) },
        signal: AbortSignal.timeout(15000), redirect: "error",
      });
    } catch {
      throw new Error("Không kết nối được GitHub API hoặc yêu cầu đã hết thời gian.");
    }
    if (response.status === 401) {
      invalidToken = true;
      stop();
      throw new Error(INVALID_TOKEN);
    }
    if ([403, 429].includes(response.status) && (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.get("retry-after"))) {
      const retry = response.headers.get("retry-after");
      const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
      const retryAt = retry ? (Number.isFinite(Number(retry)) ? now().getTime() + Number(retry) * 1000 : Date.parse(retry)) : 0;
      const deadline = Math.max(reset || 0, retryAt || 0) || now().getTime() + 60000;
      pausedUntil = Math.max(now().getTime(), deadline) + 5000;
      throw new Error(pauseMessage());
    }
    if (response.status === 404 && !allow404) throw new Error(NO_ACCESS);
    if (!response.ok && response.status !== 304 && !(allow404 && response.status === 404)) throw new Error(`GitHub API gặp lỗi (HTTP ${Number(response.status)}).`);
    return response;
  }

  async function checkRepo(value) {
    const repo = normalizeRepoName(value);
    if (!repo) return { ok: false, status: 400, error: "Repo phải có dạng owner/name." };
    if (invalidToken || pausedUntil > now().getTime()) return { ok: false, status: 400, error: status().error };
    try {
      const response = await request(`repos/${repo}`);
      const data = await response.json();
      const canonical = normalizeRepoName(data.full_name);
      if (!canonical || canonical.includes(token)) throw new Error();
      return { ok: true, repo: canonical };
    } catch (error) {
      // Only locally generated messages are exposed, never upstream bodies or exception text.
      const errorText = invalidToken ? INVALID_TOKEN : pausedUntil > now().getTime() ? pauseMessage() : error.message === NO_ACCESS ? NO_ACCESS : "Không kiểm tra được quyền truy cập repo GitHub.";
      return { ok: false, status: 400, error: errorText };
    } finally { watcher.publishRepos(); }
  }

  async function readJson(response) {
    try { return await response.json(); } catch { throw new Error("Phản hồi GitHub API không hợp lệ."); }
  }

  async function pollRepo(repo) {
    const key = repoKey(repo);
    const entry = states[key] ||= { initialized: false, etag: null, prs: {}, lastPollAt: null, lastError: "", truncated: false };
    try {
      let url = `repos/${repo}/pulls?state=open&per_page=100&sort=created&direction=desc`;
      const prs = [];
      let etag;
      let truncated = false;
      for (let page = 0; page < 3; page++) {
        const response = await request(url, { etag: page === 0 ? entry.etag : null });
        if (response.status === 304) {
          entry.lastPollAt = now().toISOString();
          entry.lastError = "";
          return;
        }
        if (page === 0) etag = response.headers.get("etag");
        const data = await readJson(response);
        if (!Array.isArray(data) || data.some((pr) => !Number.isInteger(pr?.number) || pr.number < 1 || !/^[0-9a-f]{7,64}$/i.test(pr.head?.sha))) throw new Error("Phản hồi danh sách PR không hợp lệ.");
        prs.push(...data);
        const next = response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/);
        if (!next) break;
        url = next[1];
        if (page === 2) truncated = true;
      }
      entry.truncated = truncated;
      let allSent = true;
      const open = new Set(prs.map((pr) => String(pr.number)));
      for (const pr of prs) {
        const number = String(pr.number);
        const previous = entry.prs[number];
        if (!entry.initialized || previous === pr.head.sha || watcher.canSend?.() === false) {
          entry.prs[number] = pr.head.sha;
          continue;
        }
        const { alert } = classifyGithubDelivery({ event: "pull_request", isRegistered: () => true,
          payload: { repository: { full_name: repo }, number: pr.number, pull_request: pr,
            action: previous ? "synchronize" : "opened", before: previous } });
        if (watcher.hasPendingAlert?.(alert.id)) {
          if (await watcher.recordAlert(alert, "poll")) entry.prs[number] = pr.head.sha;
          else allSent = false;
          continue;
        }
        if (previous) {
          const compared = await request(`repos/${repo}/compare/${encodeURIComponent(previous)}...${encodeURIComponent(pr.head.sha)}`, { allow404: true });
          const comparison = compared.status === 404 ? null : await readJson(compared);
          alert.forcePush = comparison?.status !== "ahead";
          let commits = comparison?.commits || [];
          let total = comparison?.total_commits || commits.length;
          if (!comparison) {
            const response = await request(`repos/${repo}/pulls/${pr.number}/commits?per_page=100`);
            commits = await readJson(response);
            total = Math.max(commits.length, pr.commits || 0);
            alert.truncated = Boolean(response.headers.get("link"));
          }
          alert.commitTotal = total;
          alert.truncated ||= commits.length > 20 || total > commits.length;
          alert.commitDetails = commits.slice(-20).map((commit) => ({ sha: String(commit.sha || "").slice(0, 64),
            message: String(commit.commit?.message || "").split(/\r?\n/)[0].trim().slice(0, 100), author: String(commit.author?.login || commit.commit?.author?.name || "—").slice(0, 100) }));
        }
        // Upstream text is untrusted, including accidental credential echoes.
        const safeAlert = JSON.parse(JSON.stringify(alert).split(token).join("[redacted]"));
        if (await watcher.recordAlert(safeAlert, "poll")) entry.prs[number] = pr.head.sha;
        else allSent = false;
      }
      if (!truncated) for (const number of Object.keys(entry.prs)) if (!open.has(number)) delete entry.prs[number];
      entry.initialized = true;
      // A 304 must never suppress retries of an unsent alert.
      entry.etag = allSent ? etag : null;
      entry.lastPollAt = now().toISOString();
      entry.lastError = allSent ? "" : "Chưa gửi được alert SeaTalk; sẽ thử lại ở lần poll tiếp theo.";
    } catch (error) {
      entry.etag = null;
      // Request and validation errors are locally generated; discard any unexpected upstream exception.
      entry.lastError = invalidToken ? INVALID_TOKEN : pausedUntil > now().getTime() ? pauseMessage()
        : [NO_ACCESS, "Không kết nối được GitHub API hoặc yêu cầu đã hết thời gian.", "Phản hồi danh sách PR không hợp lệ.", "Phản hồi GitHub API không hợp lệ.", "Liên kết phân trang GitHub không hợp lệ."].includes(error.message) || /^GitHub API gặp lỗi \(HTTP \d+\)\.$/.test(error.message) ? error.message : "Không xử lý được phản hồi GitHub API.";
    } finally {
      entry.lastPollAt = now().toISOString();
      await persist();
    }
  }

  async function cycle() {
    if (!enabled || running || invalidToken || pausedUntil > now().getTime()) return false;
    running = true;
    try {
      if (registry.ensureLoaded) {
        if (!await registry.ensureLoaded()) return false;
        if (!sheetStateLoaded) {
          states = Object.assign(Object.create(null), registry.getStates());
          sheetStateLoaded = true;
        }
        // Also retry dirty writes when the subsequent GitHub read fails or returns 304.
        await persist();
      } else if (stateError) load();
      if (stateError) return false;
      for (const { repo } of registry.list()) {
        if (invalidToken || pausedUntil > now().getTime() || stateError) break;
        await pollRepo(repo);
      }
      return true;
    } finally { running = false; watcher.publishRepos(); }
  }

  let sheetStateLoaded = false;

  function schedule(delay) {
    nextPollAt = new Date(now().getTime() + delay).toISOString();
    timer = setTimer(async () => {
      if (!started || invalidToken) return;
      schedule(intervalMs);
      try { await cycle(); } finally {
        if (invalidToken) {
          clearTimer(timer);
          nextPollAt = null;
          started = false;
        } else if (started && pausedUntil > now().getTime()) {
          clearTimer(timer);
          schedule(Math.max(intervalMs, pausedUntil - now().getTime()));
        }
        watcher.publishRepos();
      }
    }, delay);
    timer?.unref?.();
  }
  function start() {
    if (!enabled || started || invalidToken) return;
    started = true;
    schedule(10000);
  }
  function stop() { started = false; clearTimer(timer); nextPollAt = null; }
  return { enabled, start, stop, cycle, status, repoStatus, checkRepo,
    async advanceAlert(alert) {
      const entry = states[repoKey(alert.repo)];
      if (!entry?.initialized || !alert.headSha || !registry.has(alert.repo)) return;
      const previous = entry.prs[alert.number];
      if (previous !== alert.beforeSha && previous !== undefined) return;
      entry.prs[alert.number] = alert.headSha;
      entry.etag = null;
      await persist();
      watcher.publishRepos();
    },
    resetRepo(repo) { delete states[repoKey(repo)]; return persist(); },
  };
}

export { createGithubPoller };

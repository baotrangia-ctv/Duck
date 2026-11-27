import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { normalizeRepoName, repoKey } from "./github-webhook.js";
import { createGithubSheetRegistry } from "./github-sheets.js";

const MAX_REPOS = 200;

// Registered repositories persist in one small JSON file written atomically.
function createGithubRepoRegistry({ path, seeds = "", now = () => new Date(), sheets } = {}) {
  if (sheets?.spreadsheetId) return createGithubSheetRegistry({ sheets, seeds, now });
  const repos = new Map();
  let loadError = "";

  if (path && existsSync(path)) {
    try {
      const data = JSON.parse(readFileSync(path, "utf8"));
      for (const item of Array.isArray(data?.repos) ? data.repos : []) {
        const repo = normalizeRepoName(item?.repo);
        if (repo) repos.set(repoKey(repo), { repo, addedBy: String(item.addedBy || ""), addedAt: String(item.addedAt || "") });
      }
    } catch (error) {
      // Never overwrite a file we could not read; the owner must repair it first.
      loadError = `Không đọc được danh sách repo GitHub: ${error.message}`;
    }
  }

  const seedKeys = new Set();
  for (const value of String(seeds).split(",")) {
    const repo = normalizeRepoName(value);
    if (!repo) continue;
    seedKeys.add(repoKey(repo));
    repos.set(repoKey(repo), { ...(repos.get(repoKey(repo)) || { repo, addedBy: "", addedAt: "" }), fromConfig: true });
  }

  function persist() {
    if (!path) return;
    mkdirSync(dirname(path), { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ version: 1, repos: list().filter((entry) => !entry.fromConfig) }, null, 2)}\n`, "utf8");
    renameSync(temp, path);
  }

  function list() {
    return [...repos.values()].sort((a, b) => a.repo.localeCompare(b.repo));
  }

  function has(repo) {
    return repos.has(repoKey(repo));
  }

  function add(value, { addedBy = "" } = {}) {
    if (loadError) return { ok: false, status: 500, error: loadError };
    const repo = normalizeRepoName(value);
    if (!repo) return { ok: false, status: 400, error: "Repo phải có dạng owner/name hoặc URL https://github.com/owner/name." };
    if (has(repo)) return { ok: false, status: 409, error: `Repo ${repo} đã được đăng ký.` };
    if (repos.size >= MAX_REPOS) return { ok: false, status: 400, error: `Chỉ hỗ trợ tối đa ${MAX_REPOS} repo.` };
    const entry = { repo, addedBy: String(addedBy || ""), addedAt: now().toISOString() };
    repos.set(repoKey(repo), entry);
    try {
      persist();
    } catch (error) {
      repos.delete(repoKey(repo));
      return { ok: false, status: 500, error: `Không lưu được danh sách repo: ${error.message}` };
    }
    return { ok: true, repo: entry };
  }

  function remove(value) {
    if (loadError) return { ok: false, status: 500, error: loadError };
    const repo = normalizeRepoName(value);
    if (seedKeys.has(repoKey(repo))) return { ok: false, status: 400, error: "Repo từ cấu hình GITHUB_WATCH_REPOS không thể gỡ trên dashboard." };
    const entry = repo ? repos.get(repoKey(repo)) : null;
    if (!entry) return { ok: false, status: 404, error: "Repo chưa được đăng ký." };
    repos.delete(repoKey(repo));
    try {
      persist();
    } catch (error) {
      repos.set(repoKey(repo), entry);
      return { ok: false, status: 500, error: `Không lưu được danh sách repo: ${error.message}` };
    }
    return { ok: true, repo: entry };
  }

  return { add, has, list, remove, storage: "file local", get loadError() { return loadError; } };
}

export { createGithubRepoRegistry };

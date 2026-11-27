function truncate(text, limit) {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function githubText(value, limit = 120) {
  const controls = { "*": "∗", "_": "＿", "`": "ˋ", "[": "［", "]": "］" };
  return truncate(String(value || "—").replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim()
    .replace(/[*_`\[\]]/g, (character) => controls[character]), limit);
}

function githubUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === "https://github.com" && !url.username && !url.password && url.href.length <= 500 ? url.href : "";
  } catch { return ""; }
}

function buildGithubPrAlertMessage(alert, { buttons = true } = {}) {
  const labels = { PR_OPENED: "🆕 PR mới", PR_REOPENED: "♻️ PR mở lại", PR_UPDATED: "🔄 PR cập nhật" };
  const lines = [`**${githubText(alert.title)}**${alert.draft && alert.type !== "PR_UPDATED" ? " (draft)" : ""}`];
  const pullUrl = githubUrl(alert.url);
  let links;
  if (alert.type === "PR_UPDATED") {
    const commits = Array.isArray(alert.commitDetails) ? alert.commitDetails : [];
    const total = Math.max(commits.length, Number.isSafeInteger(alert.commitTotal) && alert.commitTotal >= 0 ? alert.commitTotal : 0);
    if (commits.length) {
      lines.push(`➕ ${total} commit mới${alert.forcePush ? " (force push)" : ""}:`);
      for (const commit of commits.slice(0, 5)) {
        lines.push(`• ${githubText(commit.sha).slice(0, 7)} — ${githubText(String(commit.message || "").split(/\r?\n/)[0], 72)}`);
      }
      const extra = total - Math.min(5, commits.length);
      if (extra > 0) lines.push(`• … và ${extra} commit khác`);
    } else {
      lines.push(`➕ Có commit mới (${githubText(alert.beforeSha || "?").slice(0, 7)} → ${githubText(alert.headSha || "?").slice(0, 7)})${alert.forcePush ? " (force push)" : ""}`);
    }
    const comparison = /^[a-f0-9]{7,64}$/i.test(alert.beforeSha || "") && /^[a-f0-9]{7,64}$/i.test(alert.headSha || "")
      ? githubUrl(`https://github.com/${alert.repo}/compare/${alert.beforeSha}...${alert.headSha}`) : pullUrl ? `${pullUrl.replace(/\/$/, "")}/files` : "";
    links = [["Xem thay đổi", comparison], ["Xem PR", pullUrl]];
  } else {
    links = [["Xem PR", pullUrl], ["Mở repo", githubUrl(`https://github.com/${alert.repo}`)]];
  }
  lines.push(`👤 ${githubText(alert.type === "PR_UPDATED" ? alert.sender || alert.author : alert.author, 80)} · ${githubText(alert.headRef, 80)} → ${githubText(alert.baseRef, 80)}`);
  let description = truncate(lines.join("\n"), 1000);
  if (!buttons && pullUrl) description = `${truncate(description, 1000 - pullUrl.length - 4)}\n🔗 ${pullUrl}`;
  const prefix = `${labels[alert.type] || "PR"} · `;
  const suffix = ` #${githubText(alert.number, 20)}`;
  const elements = [
    { element_type: "title", title: { text: `${prefix}${githubText(alert.repo, 100 - prefix.length - suffix.length)}${suffix}` } },
    { element_type: "description", description: { format: 1, text: description } },
  ];
  if (buttons) for (const [text, path] of links) {
    if (!path || !githubUrl(path)) continue;
    // Redirect schema remains unverified; the sender retries without buttons on API rejection.
    elements.push({ element_type: "button", button: { button_type: "redirect", text,
      mobile_link: { type: "web", path }, desktop_link: { type: "web", path } } });
  }
  return { tag: "interactive_message", interactive_message: { elements } };
}

export { buildGithubPrAlertMessage, githubText, githubUrl };

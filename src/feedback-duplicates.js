const JACCARD_THRESHOLD = 0.6;
const STOPWORDS = new Set("va la cua cac nhung mot cho voi trong khi thi ma da dang duoc nay the a an the and or is are to of in on for with".split(" "));

function normalizeDescription(value) {
  return String(value ?? "").replace(/^'/, "").toLowerCase().normalize("NFD")
    .replace(/\p{M}/gu, "").replace(/đ/g, "d")
    .replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

function tokens(text) {
  return text.split(" ").filter((token) => token.length >= 2 && !STOPWORDS.has(token));
}

function findDuplicateFeedback(newItem, existingRows, { threshold = JACCARD_THRESHOLD, requireSameType = true } = {}) {
  const text = normalizeDescription(newItem.description);
  if (!text) return [];
  const words = tokens(text);
  const wordSet = new Set(words);
  const matches = [];
  for (const row of existingRows) {
    const rawNo = String(row?.[0] ?? "").trim();
    const no = Number(rawNo);
    if (!/^\d+$/.test(rawNo) || !Number.isSafeInteger(no)) continue;
    const other = normalizeDescription(row[4]);
    if (!other) continue;
    const otherWords = tokens(other);
    let score, reason;
    if (text === other) {
      score = 1; reason = "exact";
    } else if ((text.includes(other) && otherWords.length >= 4) || (other.includes(text) && words.length >= 4)) {
      score = 0.95; reason = "containment";
    } else {
      if (requireSameType && normalizeDescription(newItem.type) !== normalizeDescription(row[6])) continue;
      const otherSet = new Set(otherWords);
      const union = new Set([...wordSet, ...otherSet]).size;
      score = union ? [...wordSet].filter((word) => otherSet.has(word)).length / union : 0;
      if (!union || score < threshold) continue;
      reason = "jaccard";
    }
    matches.push({ no, score, reason });
  }
  return matches.sort((a, b) => b.score - a.score || b.no - a.no)
    .filter((match, index, all) => all.findIndex((item) => item.no === match.no) === index).slice(0, 3);
}

export { findDuplicateFeedback, JACCARD_THRESHOLD };

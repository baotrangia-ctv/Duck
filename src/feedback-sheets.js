import { literalSheetText } from "./sheet-text.js";
import { SheetsClient } from "./sheets-client.js";
import { findDuplicateFeedback } from "./feedback-duplicates.js";

function feedbackDate(value = new Date()) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Ho_Chi_Minh", month: "2-digit", day: "2-digit", year: "numeric",
  }).format(new Date(value));
}

function buildFeedbackRow({ no, name, category = "OTHER", createdAt, description = "", references = [], type = "IMPROVEMENT", note = "" }) {
  const email = String(name || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error("Thiếu email người gửi. Vui lòng gửi lại góp ý bằng tài khoản SeaTalk có email.");
  return [[no, literalSheetText(email), literalSheetText(category), createdAt, literalSheetText(description), literalSheetText(references.length ? references.join("\n") : "N/A"), literalSheetText(type), "P2", "OPEN", literalSheetText(note)]];
}

class FeedbackSheetsClient extends SheetsClient {
  constructor(options = {}) {
    super({ range: "A:J", ...options });
  }

  async readFeedbackSnapshot(token) {
    const rows = await this.readValues(`${this.sheetName}!A2:J`, token);
    let maxNo = 0;
    for (const row of rows) {
      const raw = String(row?.[0] ?? "").trim();
      if (/^\d+$/.test(raw)) maxNo = Math.max(maxNo, Number(raw));
    }
    return { rows, no: maxNo + 1 };
  }

  appendFeedback(feedback) {
    return this.enqueue(async () => {
      // Validate before token requests or number allocation.
      buildFeedbackRow(feedback);
      const token = await this.getAccessToken();
      const { no, rows } = await this.readFeedbackSnapshot(token);
      const duplicateOf = findDuplicateFeedback(feedback, rows).map((match) => match.no);
      const note = duplicateOf.length ? `Có thể trùng với No ${duplicateOf.join(", ")}` : "";
      const values = buildFeedbackRow({ ...feedback, no, note, createdAt: feedbackDate(feedback.createdAt || this.now()) });
      return { no, duplicateOf, ...await this.appendValues(values, token) };
    });
  }
}

export { FeedbackSheetsClient, buildFeedbackRow, feedbackDate };

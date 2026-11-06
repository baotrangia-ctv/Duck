import { literalSheetText } from "./sheet-text.js";
import { SheetsClient } from "./sheets-client.js";

function feedbackDate(value = new Date()) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Ho_Chi_Minh", month: "2-digit", day: "2-digit", year: "numeric",
  }).format(new Date(value));
}

function buildFeedbackRow({ no, name, category = "OTHER", createdAt, description = "", references = [], type = "IMPROVEMENT" }) {
  const email = String(name || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error("Thiếu email người gửi. Vui lòng gửi lại góp ý bằng tài khoản SeaTalk có email.");
  return [[no, literalSheetText(email), literalSheetText(category), createdAt, literalSheetText(description), literalSheetText(references.length ? references.join("\n") : "N/A"), literalSheetText(type), "P2", "OPEN"]];
}

class FeedbackSheetsClient extends SheetsClient {
  appendFeedback(feedback) {
    return this.enqueue(async () => {
      // Validate before token requests or number allocation.
      buildFeedbackRow(feedback);
      const token = await this.getAccessToken();
      const no = await this.nextNumericId(token);
      const values = buildFeedbackRow({ ...feedback, no, createdAt: feedbackDate(feedback.createdAt || this.now()) });
      return { no, ...await this.appendValues(values, token) };
    });
  }
}

export { FeedbackSheetsClient, buildFeedbackRow, feedbackDate };

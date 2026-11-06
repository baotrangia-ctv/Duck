import { readFileSync } from "node:fs";
import { stripLeadingMentions } from "./message-mentions.js";

const FEEDBACK_POLICY = readFileSync(new URL("../rules/FEEDBACK_POLICY.md", import.meta.url), "utf8").trim();
const CATEGORIES = ["PERFORMANCE", "SCRIPTING", "PHYSICS", "UI/UX", "GAMEPLAY", "TOOL", "BUILD", "VFX", "DOCUMENT", "OTHER"];
const TYPES = ["BUG", "IMPROVEMENT", "FEATURE REQUEST"];
function keywords(alternatives) {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, "u");
}

const categoryRules = [
  keywords("lag|fps|performance|memory|hiệu năng|giật|bộ nhớ|hieu nang|bi giat|bo nho"),
  keywords("script|scripting|api|lua|kịch bản|kich ban"),
  keywords("physics|collision|gravity|vật lý|va chạm|trọng lực|vat ly|va cham|trong luc"),
  keywords("ui|ux|interface|layout|giao diện|bố cục|giao dien|bo cuc"),
  keywords("gameplay|balance|mechanic|mechanics|cân bằng|lối chơi|can bang|loi choi"),
  keywords("tool|editor|công cụ|trình chỉnh sửa|cong cu|trinh chinh sua"),
  keywords("build|compile|package|biên dịch|đóng gói|bien dich|dong goi"),
  keywords("vfx|effect|effects|particle|particles|hiệu ứng|hieu ung"),
  keywords("document|documentation|tutorial|tài liệu|hướng dẫn|tai lieu|huong dan"),
];
const bugRule = keywords("bug|error|crash|broken|lỗi|hỏng|không hoạt động|bi loi|khong hoat dong");
const featureRule = keywords("feature request|new feature|add|thêm|tính năng mới|đề xuất tính năng|them|tinh nang moi|de xuat tinh nang");

function extractFeedback(text, payload = {}) {
  const description = stripLeadingMentions(text, payload);
  const normalized = description.normalize("NFC").toLocaleLowerCase("vi-VN");
  const index = categoryRules.findIndex((rule) => rule.test(normalized));
  const type = bugRule.test(normalized) ? "BUG"
    : featureRule.test(normalized) ? "FEATURE REQUEST" : "IMPROVEMENT";
  const references = [...new Set(description.match(/https?:\/\/[^\s<>"']+/gi) || [])]
    .map((url) => url.replace(/[.,;!?)}\]]+$/, ""));
  return { description, category: CATEGORIES[index < 0 ? 9 : index], type, references };
}

function createFeedbackExtractor({ provider = "rules", chatflowUrl = "", chatflowToken = "", compassBaseUrl = "https://compass.llm.shopee.io/compass-api/v1", compassApiKey = "", compassModel = "compass-max", fetchImpl = (...args) => fetch(...args) } = {}) {
  const selected = String(provider).toLowerCase();
  const resolved = selected === "rules" ? "rules"
    : ["auto", "chatflow"].includes(selected) && chatflowUrl && chatflowToken ? "chatflow"
      : ["auto", "compass"].includes(selected) && compassApiKey ? "compass" : "rules";
  const prompt = `${FEEDBACK_POLICY}\nReturn only JSON: {"category": one of ${JSON.stringify(CATEGORIES)}, "type": one of ${JSON.stringify(TYPES)}}.`;
  return {
    provider: resolved,
    configured: true,
    async extract(text, payload = {}) {
      const fallback = extractFeedback(text, payload);
      if (!fallback.description || resolved === "rules") return fallback;
      try {
        const chatflow = resolved === "chatflow";
        const response = await fetchImpl(chatflow ? chatflowUrl : `${compassBaseUrl.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${chatflow ? chatflowToken : compassApiKey}`, "Content-Type": "application/json" },
          signal: AbortSignal.timeout(15_000),
          body: JSON.stringify(chatflow ? { query: `${prompt}\nMessage:\n${fallback.description}` } : {
            model: compassModel, temperature: 0,
            messages: [{ role: "system", content: prompt }, { role: "user", content: fallback.description }],
          }),
        });
        if (!response.ok) return fallback;
        let content;
        if (chatflow) {
          const raw = await response.text();
          const frames = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).filter((line) => line && line !== "[DONE]");
          if (frames.length) {
            content = frames.map((frame) => {
              const data = JSON.parse(frame);
              return data.message?.text ?? data.answer ?? data.text ?? data.output?.text ?? data.output ?? "";
            }).join("");
          } else {
            const data = JSON.parse(raw);
            content = data.answer ?? data.text ?? data.output?.text ?? data.output ?? raw;
          }
        } else content = (await response.json())?.choices?.[0]?.message?.content;
        const data = JSON.parse(String(content).slice(String(content).indexOf("{"), String(content).lastIndexOf("}") + 1));
        return { ...fallback, category: CATEGORIES.includes(data.category) ? data.category : fallback.category, type: TYPES.includes(data.type) ? data.type : fallback.type };
      } catch { return fallback; }
    },
  };
}

export { createFeedbackExtractor, extractFeedback, CATEGORIES, TYPES, FEEDBACK_POLICY };

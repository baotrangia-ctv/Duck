import { readFileSync } from "node:fs";
import { stripLeadingMentions } from "./message-mentions.js";

const FEEDBACK_POLICY = readFileSync(new URL("../rules/FEEDBACK_POLICY.md", import.meta.url), "utf8").trim();
const CATEGORIES = ["PERFORMANCE", "SCRIPTING", "PHYSICS", "UI/UX", "GAMEPLAY", "TOOL", "BUILD", "VFX", "DOCUMENT", "OTHER"];
const TYPES = ["BUG", "IMPROVEMENT", "FEATURE REQUEST"];
const categoryRules = [
  /\b(lag|fps|performance|memory|hieu nang|giat|bo nho)\b/,
  /\b(script|scripting|api|lua|kich ban)\b/,
  /\b(physics|collision|gravity|vat ly|va cham|trong luc)\b/,
  /\b(ui|ux|interface|layout|giao dien|bo cuc)\b/,
  /\b(gameplay|balance|mechanic|mechanics|can bang|loi choi)\b/,
  /\b(tool|editor|cong cu|trinh chinh sua)\b/,
  /\b(build|compile|package|bien dich|dong goi)\b/,
  /\b(vfx|effect|effects|particle|particles|hieu ung)\b/,
  /\b(document|documentation|tutorial|tai lieu|huong dan)\b/,
];

function extractFeedback(text, payload = {}) {
  const description = stripLeadingMentions(text, payload);
  const normalized = description.normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/g, "d").toLowerCase();
  const index = categoryRules.findIndex((rule) => rule.test(normalized));
  const type = /\b(bug|error|crash|broken|loi|hong|khong hoat dong)\b/.test(normalized) ? "BUG"
    : /\b(feature request|new feature|add|them|tinh nang moi|de xuat tinh nang)\b/.test(normalized) ? "FEATURE REQUEST" : "IMPROVEMENT";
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

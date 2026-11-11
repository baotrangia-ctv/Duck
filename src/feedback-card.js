const feedbackTypes = ["BUG", "IMPROVEMENT", "FEATURE REQUEST"];

function buildFeedbackCard(draft, { completed = false } = {}) {
  const elements = [
    { element_type: "title", title: { text: completed ? `Đã ghi góp ý #${draft.no}` : "Xác nhận góp ý" } },
    { element_type: "description", description: { format: 1, text: [
      `**Người gửi:** ${draft.name || "Chưa có email"}`,
      `**Nội dung:** ${draft.description}`,
      `**Danh mục gợi ý:** ${draft.category}`,
      `**Tham chiếu:** ${draft.references?.length ? draft.references.join("\n") : "N/A"}`,
      `**Loại:** ${draft.type}`,
      "**Ưu tiên:** P2",
      "**Trạng thái:** OPEN",
      ...(completed && draft.duplicateOf?.length ? [`Có thể trùng với No ${draft.duplicateOf.join(", ")}`] : []),
    ].join("\n") } },
  ];
  if (!completed) elements.push(
    { element_type: "button_group", button_group: feedbackTypes.map((type) => ({
      button_type: "callback", text: `${draft.type === type ? "✓ " : ""}${type}`,
      value: `fb:type:${draft.draftId}:${type.replace(/ /g, "_")}`,
    })) },
    { element_type: "button", button: { button_type: "callback", text: "Xác nhận", value: `fb:confirm:${draft.draftId}` } },
  );
  return { tag: "interactive_message", interactive_message: { elements } };
}

export { buildFeedbackCard };

function parseFeedbackButtonValue(value) {
  const match = String(value || "").match(/^fb:(confirm|confirmed|type):([A-Za-z0-9_-]+)(?::(BUG|IMPROVEMENT|FEATURE_REQUEST))?$/);
  if (!match || (match[1] === "type") !== Boolean(match[3])) return null;
  return { kind: match[1], draftId: match[2], ...(match[3] ? { type: match[3].replace(/_/g, " ") } : {}) };
}

export { parseFeedbackButtonValue };

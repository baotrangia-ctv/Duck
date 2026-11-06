function feedbackConfiguration({ appId = "", appSecret = "", signingSecret = "", spreadsheetId = "", sheetName = "Sheet1", writeEnabled = "false", provider = "rules" } = {}, { loopback = false } = {}) {
  const configured = Boolean(appId.trim() && appSecret.trim() && spreadsheetId.trim());
  if (configured && !loopback && !signingSecret.trim()) {
    throw new Error("FEEDBACK_SEATALK_SIGNING_SECRET is required when feedback is enabled off loopback.");
  }
  return { appId, appSecret, signingSecret, spreadsheetId, sheetName: sheetName || "Sheet1", provider: provider || "rules", writeEnabled: String(writeEnabled).toLowerCase() === "true", enabled: configured };
}

export { feedbackConfiguration };

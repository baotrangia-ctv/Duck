function feedbackConfiguration(input = {}, { loopback = false, warn = (message) => console.warn(message) } = {}) {
  const { appId = "", appSecret = "", accessToken = "", signingSecret = "", spreadsheetId = "", sheetName = "Sheet1", range = "A:J", writeEnabled = "false", provider = "rules" } = input;
  const configured = Boolean((accessToken.trim() || (appId.trim() && appSecret.trim())) && spreadsheetId.trim());
  if (!configured && Object.values(input).some((value) => String(value || "").trim())) {
    const groups = [
      ["SeaTalk", [[accessToken || appId, "FEEDBACK_SEATALK_APP_ID (or FEEDBACK_SEATALK_ACCESS_TOKEN)"], [accessToken || appSecret, "FEEDBACK_SEATALK_APP_SECRET (or FEEDBACK_SEATALK_ACCESS_TOKEN)"], ...(!loopback ? [[signingSecret, "FEEDBACK_SEATALK_SIGNING_SECRET"]] : [])]],
      ["Sheets", [[spreadsheetId, "FEEDBACK_GOOGLE_SHEETS_SPREADSHEET_ID"]]],
    ].map(([group, entries]) => {
      const missing = entries.filter(([value]) => !String(value).trim()).map(([, name]) => name);
      return missing.length ? `${group}: ${missing.join(", ")}` : "";
    }).filter(Boolean);
    warn(`Feedback Collection: incomplete configuration; missing ${groups.join("; ")}`);
  }
  if (configured && !loopback && !signingSecret.trim()) {
    throw new Error("FEEDBACK_SEATALK_SIGNING_SECRET is required when feedback is enabled off loopback.");
  }
  return { appId, appSecret, accessToken, signingSecret, range: range || "A:J", spreadsheetId, sheetName: sheetName || "Sheet1", provider: provider || "rules", writeEnabled: String(writeEnabled).toLowerCase() === "true", enabled: configured };
}

export { feedbackConfiguration };

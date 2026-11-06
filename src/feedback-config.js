function feedbackConfiguration(input = {}, { loopback = false, warn = (message) => console.warn(message) } = {}) {
  const { appId = "", appSecret = "", signingSecret = "", spreadsheetId = "", sheetName = "Sheet1", writeEnabled = "false", provider = "rules" } = input;
  const configured = Boolean(appId.trim() && appSecret.trim() && spreadsheetId.trim());
  if (!configured && Object.values(input).some((value) => String(value || "").trim())) {
    const groups = [
      ["SeaTalk", [[appId, "FEEDBACK_SEATALK_APP_ID"], [appSecret, "FEEDBACK_SEATALK_APP_SECRET"]]],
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
  return { appId, appSecret, signingSecret, spreadsheetId, sheetName: sheetName || "Sheet1", provider: provider || "rules", writeEnabled: String(writeEnabled).toLowerCase() === "true", enabled: configured };
}

export { feedbackConfiguration };

function verifiedMentions(text, payload) {
  const source = String(text ?? "");
  const mentions = payload?.event?.message?.text?.mentioned_list;
  return (Array.isArray(mentions) ? mentions : []).filter((mention) => {
    const location = mention?.location;
    const length = mention?.length;
    return Number.isInteger(location) && Number.isInteger(length) && location >= 0 && length > 0
      && location + length <= source.length && Boolean(mention.username)
      && source.slice(location, location + length) === `@${mention.username}`;
  });
}

function isBotAddressed(record, botAppId = record?.appId) {
  if (record?.parsed?.kind !== "message") return false;
  const type = record.parsed.eventType;
  if (["message_from_bot_subscriber", "new_bot_subscriber_message"].includes(type)) return true;
  if (type === "message" && !record.parsed.groupId) return true;
  const messageText = record.payload?.event?.message?.text;
  const text = messageText?.content ?? messageText?.plain_text ?? record.parsed.text;
  return verifiedMentions(text, record.payload).some((mention) => {
    const appId = mention.app_id || mention.bot_id;
    if (appId) return Boolean(botAppId && appId === botAppId);
    // Mention-event delivery attests the routing bot; person mentions have employee/email identity.
    return ["new_mentioned_message_received_from_group_chat", "new_mentioned_message_received_from_thread"].includes(type)
      && !mention.email && !mention.user_email && !mention.email_address
      && !mention.employee_code && !mention.seatalk_id;
  });
}

function stripLeadingMentions(text, payload) {
  const source = String(text ?? "");
  const mentions = payload?.event?.message?.text?.mentioned_list;
  let start = 0;
  // Display names can contain spaces; only remove verified leading mention spans.
  for (const mention of Array.isArray(mentions) ? [...mentions].sort((a, b) => a?.location - b?.location) : []) {
    const location = mention?.location;
    const length = mention?.length;
    if (!Number.isInteger(location) || !Number.isInteger(length) || length <= 0
      || location < start || location + length > source.length
      || source.slice(start, location).trim()
      || !mention.username || source.slice(location, location + length).trim() !== `@${mention.username}`) continue;
    start = location + length;
  }
  return source.slice(start).trim();
}

export { stripLeadingMentions, verifiedMentions, isBotAddressed };

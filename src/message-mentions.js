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

export { stripLeadingMentions };

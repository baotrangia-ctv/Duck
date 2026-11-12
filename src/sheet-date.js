const DAY_MS = 86_400_000;
const SHEETS_EPOCH = Date.UTC(1899, 11, 30);
const MIN_SERIAL = (Date.UTC(2000, 0, 1) - SHEETS_EPOCH) / DAY_MS;
const MAX_SERIAL = (Date.UTC(2100, 0, 1) - SHEETS_EPOCH) / DAY_MS;

function formatDate(date) {
  return `${String(date.getUTCMonth() + 1).padStart(2, "0")}/${String(date.getUTCDate()).padStart(2, "0")}/${date.getUTCFullYear()}`;
}

function normalizeSheetDeadline(value) {
  const text = String(value ?? "").trim();
  const serial = Number(text);
  // Limit recovery to whole-day serials in 2000–2099; unrelated numbers stay untouched.
  if (/^\d{5}$/.test(text) && serial >= MIN_SERIAL && serial < MAX_SERIAL) {
    return formatDate(new Date(SHEETS_EPOCH + serial * DAY_MS));
  }
  return text;
}

function deadlineToSheetValue(value) {
  const text = normalizeSheetDeadline(value);
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const local = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  // Preserve incomplete/invalid dates as literal text instead of letting the locale guess.
  const literal = text ? `'${text}` : "";
  if (!iso && !local) return literal;
  const [year, month, day] = iso
    ? iso.slice(1).map(Number)
    : [Number(local[3]), Number(local[1]), Number(local[2])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return literal;
  return (date.getTime() - SHEETS_EPOCH) / DAY_MS;
}

export { normalizeSheetDeadline, deadlineToSheetValue };

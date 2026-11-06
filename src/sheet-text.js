// USER_ENTERED interprets these leading characters as formulas or control input.
function literalSheetText(value) {
  const text = String(value ?? "");
  return /^[=+@\-\t\r]/.test(text) ? "'" + text : text;
}

export { literalSheetText };

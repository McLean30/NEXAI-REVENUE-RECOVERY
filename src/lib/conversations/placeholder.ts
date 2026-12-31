/**
 * Text that only stands for "no value": empty, or a placeholder a script produced
 * ("undefined", "null", "[object Object]"...). Such text is never shown or treated as
 * a customer's words. Mirrors nrr_private.is_placeholder_text in the database and
 * isPlaceholderText in the inbound handler.
 */
export function isPlaceholderText(v: unknown): boolean {
  if (v === null || v === undefined || typeof v !== "string") return true;
  const t = v.trim().replace(/^["'\s]+|["'\s]+$/g, "").toLowerCase();
  return t === "" || ["undefined", "null", "nil", "none", "nan", "[object object]", "{}", "[]", "n/a"].includes(t);
}

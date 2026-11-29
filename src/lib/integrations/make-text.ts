/**
 * Pure helpers for reading Make.com error responses (browser-safe).
 */

/**
 * Field names from a Make.com 400 response, when it lists them (e.g.
 * {"missing_fields":["x"]} or {"error":"Missing required field: x"}).
 * Only identifier-like names are returned; anything else is dropped.
 */
export function missingFieldsFrom400(text: string): string[] {
  const names = new Set<string>();
  const ident = /^[A-Za-z_][A-Za-z0-9_.]{0,60}$/;
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    obj = null;
  }
  if (obj && typeof obj === "object") {
    for (const key of ["missing_fields", "missing", "required_fields", "fields", "errors"]) {
      const v = (obj as Record<string, unknown>)[key];
      if (Array.isArray(v)) for (const x of v) if (typeof x === "string" && ident.test(x)) names.add(x);
    }
  }
  if (names.size) return [...names].slice(0, 20);
  // Otherwise look for "missing/required field: x" in the error message text only.
  const sources = obj && typeof obj === "object" ? Object.values(obj as Record<string, unknown>).filter((v): v is string => typeof v === "string") : [text];
  for (const src of sources) {
    for (const m of src.slice(0, 2000).matchAll(/\b(?:missing|required)\b[^:\n]{0,30}?\b(?:field|parameter|property|key)s?\b\s*[:=]?\s*["'`]?([A-Za-z_][A-Za-z0-9_.]{1,60})/gi)) names.add(m[1].replace(/\.+$/, ""));
  }
  return [...names].slice(0, 20);
}

/**
 * A short, safe version of a scenario's error message for display: no URLs,
 * no control characters, at most 300 characters. Only used for 4xx responses
 * from our own scenarios (validation messages).
 */
export function safeErrorDetail(text: string): string {
  let msg = text;
  try {
    const obj: unknown = JSON.parse(text);
    if (obj && typeof obj === "object") {
      const o = obj as Record<string, unknown>;
      const parts = ["error", "message", "detail", "reason", "errors"].map((k) => o[k]).flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v): v is string => typeof v === "string");
      msg = parts.join(" — ");
    }
  } catch {
    /* plain text */
  }
  return msg
    .replace(/\bhttps?:\/\/\S+|\bwww\.\S+|\b[\w.-]*hook[\w.-]*\.make\.com\S*/gi, "[link removed]")
    .replace(/<[^>]{0,200}>/g, " ")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

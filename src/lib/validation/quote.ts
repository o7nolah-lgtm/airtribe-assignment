import { experienceYears } from "./fields";
import { fold, isWordChar } from "./text";
import type { DetailSource, LeadField, PendingQuestion } from "./types";

// Punctuation and symbols at the ends of a quote are ignored:
// "riya@gmail.com." matches "riya@gmail.com".
function trimQuote(quote: string): string {
  return fold(quote).replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, "");
}

function lastChar(s: string): string | undefined {
  return Array.from(s).pop();
}

function firstChar(s: string): string | undefined {
  return Array.from(s)[0];
}

// True if the quote appears in the message as whole words, ignoring case,
// spacing and end punctuation. "Riya" is not in "Priya"; "3" is not in "13".
export function quoteAppears(message: string, quote: string): boolean {
  const q = trimQuote(quote);
  if (!q) return false;
  const m = fold(message);
  const qStartsWord = isWordChar(firstChar(q));
  const qEndsWord = isWordChar(lastChar(q));

  for (let i = m.indexOf(q); i !== -1; i = m.indexOf(q, i + 1)) {
    const before = lastChar(m.slice(0, i));
    const after = firstChar(m.slice(i + q.length));
    if (qStartsWord && isWordChar(before)) continue;
    if (qEndsWord && isWordChar(after)) continue;
    return true;
  }
  return false;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === "number" || typeof b === "number") return a === b;
  return typeof a === "string" && typeof b === "string" && fold(a) === fold(b);
}

// A detail is usable only if the user said it in this message, or it is a
// "yes" to the bot asking to confirm exactly this field and value.
export function checkSource(
  field: LeadField,
  value: unknown,
  source: DetailSource,
  message: string,
  pending: PendingQuestion | null,
): { ok: true } | { ok: false; reason: "not_in_message" | "bad_confirmation" } {
  if (source.kind === "quote") {
    return quoteAppears(message, source.quote) ? { ok: true } : { ok: false, reason: "not_in_message" };
  }
  // Experience arrives as { years, months }; the bot asked about the total.
  const compared = field === "experience" ? experienceYears(value) : value;
  const confirmsThis = pending?.kind === "confirm" && pending.field === field && sameValue(pending.value, compared);
  return confirmsThis ? { ok: true } : { ok: false, reason: "bad_confirmation" };
}

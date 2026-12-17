import { validateEmail } from "./fields";
import { matchProgram } from "./programs";
import { quoteAppears } from "./quote";
import { asciiDigits, fold } from "./text";
import type { LeadField, ProgramRef } from "./types";

// Can code tie the value the LLM extracted to its own quote?
//
//   true  → verified: saved, no further check
//   false → unverified: still saved, but echoed back to the user and, if the
//           verifier is on, sent to it (PLAN.md §3, §3a)
//
// Only called for values that are already valid, whose quote is in the
// message and that contradicts() didn't reject. Comparison is literal: no word
// lists, no translation, no unit conversion. Anything outside that (other
// scripts, spoken emails, "dev" for "Developer") is unverified rather than
// guessed at. Experience is never verified: code can't read the unit, so the
// 6 in "6 months" proves nothing about "6 years".
export function valueMatchesQuote(
  field: LeadField,
  value: unknown,
  quote: string,
  programs: ProgramRef[] = [],
): boolean {
  switch (field) {
    case "name":
      return typeof value === "string" && quoteAppears(quote, value);
    case "jobRole":
      return typeof value === "string" && allWordsInQuote(value, quote);
    case "email":
      return typeof value === "string" && emailInQuote(value, quote);
    case "experience":
      return false;
    case "program":
      return typeof value === "string" && programInQuote(value, quote, programs);
  }
}

const words = (text: string) => fold(text).split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);

// Every word of the role is in the quote, in any order.
function allWordsInQuote(value: string, quote: string): boolean {
  const valueWords = words(value);
  const quoteWords = new Set(words(quote));
  return valueWords.length > 0 && valueWords.every((w) => quoteWords.has(w));
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The address is in the quote as typed (case aside), not as the tail of a
// longer one ("riya@" in "priya@") and not cut short ("gmail.co" in "gmail.com").
function emailInQuote(value: string, quote: string): boolean {
  const v = value.trim().toLowerCase();
  if (!v) return false;
  return new RegExp(`(?<![a-z0-9._%+-])${escapeRegExp(v)}(?![a-z0-9-]|\\.[a-z0-9])`).test(fold(quote));
}

// Can code prove the value wrong, without word lists? Then it's rejected
// ("mismatch") and asked again, instead of saved and echoed.
//   email:      the message has typed addresses and the value isn't one of them
//   experience: the quote has digits and the value's numbers aren't among them
// Other fields: never (code has nothing literal to prove them wrong with).
export function contradicts(field: LeadField, value: unknown, quote: string | null, message: string): boolean {
  switch (field) {
    case "email":
      return typeof value === "string" && emailContradicted(value, message);
    case "experience":
      return quote !== null && experienceContradicted(value, quote);
    default:
      return false;
  }
}

// Anything typed as local-part@domain. The local part uses only the
// characters an address can have, so "email:riya@x.com" yields "riya@x.com".
// End punctuation is stripped from the domain. An incomplete one
// ("riya@gmail") counts too, so the LLM can't complete it into something else.
const TYPED_EMAIL = /[\p{L}\p{N}!#$%&'*+/=?^_`{|}~.-]+@[^\s@]+/gu;

function typedEmails(message: string): Set<string> {
  const found = new Set<string>();
  for (const [token] of message.normalize("NFKC").matchAll(TYPED_EMAIL)) {
    found.add(token.replace(/[\p{P}\p{S}]+$/gu, "").toLowerCase());
  }
  return found;
}

function emailContradicted(value: string, message: string): boolean {
  const typed = typedEmails(message);
  if (typed.size === 0) return false;
  const v = validateEmail(value);
  return !(v.ok && typed.has(v.value));
}

const round1 = (x: number) => Math.round((x + Number.EPSILON) * 10) / 10;

// Numbers written as digits in the quote, in any script. "13" is 13, never 3.
function numbersInQuote(quote: string): Set<number> {
  return new Set([...asciiDigits(fold(quote)).matchAll(/\d+(?:\.\d+)?/g)].map((m) => round1(Number.parseFloat(m[0]))));
}

// One { years, months } is consistent with the digits written if its total
// is one of them ("1.5 years" → { 1, 6 }), or each non-zero part is
// ("1 year 6 months" → { 1, 6 }). Zero needs a written 0.
function durationWritten(d: unknown, written: Set<number>): boolean {
  if (typeof d !== "object" || d === null) return true; // malformed: the validator rejects it
  const { years, months } = d as { years?: unknown; months?: unknown };
  const y = typeof years === "number" ? years : 0;
  const m = typeof months === "number" ? months : 0;
  if (written.has(round1(y + m / 12))) return true;
  const parts = [y, m].filter((n) => n !== 0);
  return parts.length > 0 && parts.every((n) => written.has(round1(n)));
}

// The quote has digits and the value can't be read from them: "3 years" → 5,
// "2 years" → 0, "6 months" → { years: 0.5 } (the LLM must not convert).
// Units aren't read: "6 months" → 6 years passes here and stays unverified.
function experienceContradicted(value: unknown, quote: string): boolean {
  const written = numbersInQuote(quote);
  if (written.size === 0) return false;
  if (typeof value === "object" && value !== null && "min" in value && "max" in value) {
    return !durationWritten(value.min, written) || !durationWritten(value.max, written);
  }
  return !durationWritten(value, written);
}

// Programs named anywhere in the quote, trying every run of up to four words.
function programsNamed(quote: string, programs: ProgramRef[]): Set<string> {
  const ws = fold(quote).split(" ").filter(Boolean);
  const ids = new Set<string>();
  for (let i = 0; i < ws.length; i++) {
    for (let len = 1; len <= 4 && i + len <= ws.length; len++) {
      const m = matchProgram(ws.slice(i, i + len).join(" "), programs);
      if (m.kind === "matched") ids.add(m.program.id);
    }
  }
  return ids;
}

// The value is in the quote, or the quote names the same program ("Product
// Management" for "PM course chahiye"). Uses the program list itself, which
// "program must match one in our list" needs anyway.
function programInQuote(value: string, quote: string, programs: ProgramRef[]): boolean {
  if (quoteAppears(quote, value)) return true;
  const m = matchProgram(value, programs);
  return m.kind === "matched" && programsNamed(quote, programs).has(m.program.id);
}

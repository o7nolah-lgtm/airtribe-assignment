import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { isProgramName } from "./programs";
import { collapse, FILLER, letterCount, wordKey } from "./text";
import type { ExperienceInput, FieldResult, Flag, ProgramRef } from "./types";

const ok = <T>(value: T, flags: Flag[] = []): FieldResult<T> => ({ ok: true, value, flags });
const bad = <T>(reason: Extract<FieldResult<T>, { ok: false }>["reason"]): FieldResult<T> => ({
  ok: false,
  reason,
});

export const LIMITS = {
  nameMax: 80,
  emailMax: 254,
  jobRoleMax: 120,
  experienceMax: 50,
} as const;

// Letters in any script, combining marks, spaces, and . ' ’ - only.
const NAME_CHARS = /^[\p{L}\p{M}\s.'’-]*$/u;

export function validateName(input: string, programs: ProgramRef[] = []): FieldResult<string> {
  const s = collapse(input);
  if (s.length > LIMITS.nameMax) return bad("too_long");
  // Filler first, so "OK!" is logged as filler, not as a bad character.
  if (FILLER.has(wordKey(s))) return bad("filler");
  if (!NAME_CHARS.test(s)) return bad("bad_format");
  if (letterCount(s) < 2) return bad("too_short");
  if (isProgramName(s, programs)) return bad("is_program");
  return ok(s, s.includes(" ") ? [] : ["single_word"]);
}

// Practical check, not full RFC 5322: no leading, trailing or double dots,
// a domain with at least one dot and a TLD of two or more letters.
const EMAIL =
  /^(?!\.)(?!.*\.\.)[a-z0-9!#$%&'*+/=?^_`{|}~.-]+(?<!\.)@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

export function validateEmail(input: string): FieldResult<string> {
  const s = input.normalize("NFKC").trim().toLowerCase();
  if (s.length > LIMITS.emailMax) return bad("too_long");
  return EMAIL.test(s) ? ok(s) : bad("bad_format");
}

// Full metadata ("max") so validity checks number patterns, not just length.
// India is the default country for numbers without a country code.
export function validatePhone(input: string): FieldResult<string> {
  const phone = input.trim() ? parsePhoneNumberFromString(input, "IN") : undefined;
  return phone?.isValid() ? ok(phone.number) : bad("bad_format");
}

// Two decimal places, so each month count survives (3 months → 0.25, 4 →
// 0.33). Number.EPSILON avoids 1.005 * 100 = 100.4999... rounding down.
function roundTwoDecimals(x: number): number {
  return Math.round((x + Number.EPSILON) * 100) / 100 + 0; // + 0 turns -0 into 0
}

const isPart = (x: unknown): x is number | null | undefined =>
  x === null || x === undefined || (typeof x === "number" && Number.isFinite(x));

// Total years from { years, months }, or null if it isn't one.
function durationYears(x: unknown): number | null {
  if (typeof x !== "object" || x === null || "min" in x || "max" in x) return null;
  const { years, months } = x as { years?: unknown; months?: unknown };
  if (!isPart(years) || !isPart(months)) return null;
  if (years == null && months == null) return null;
  return (years ?? 0) + (months ?? 0) / 12;
}

function inRange(total: number, flags: Flag[]): FieldResult<number> {
  if (total < 0) return bad("out_of_range");
  const years = roundTwoDecimals(total);
  if (years > LIMITS.experienceMax) return bad("out_of_range");
  return ok(years, flags);
}

function hasNegative(x: unknown): boolean {
  const { years, months } = x as { years?: number | null; months?: number | null };
  return (years ?? 0) < 0 || (months ?? 0) < 0;
}

// { years, months }, or a range of two from which the lower end is kept.
// Code does the maths; the result has two decimals.
export function validateExperience(input: ExperienceInput | unknown): FieldResult<number> {
  if (typeof input !== "object" || input === null) return bad("bad_format");
  if ("min" in input || "max" in input) {
    const { min, max } = input as { min?: unknown; max?: unknown };
    const lo = durationYears(min);
    const hi = durationYears(max);
    if (lo === null || hi === null || lo > hi) return bad("bad_format");
    if (hasNegative(min) || hasNegative(max)) return bad("out_of_range");
    return inRange(lo, ["range_lower_bound"]);
  }
  const total = durationYears(input);
  if (total === null) return bad("bad_format");
  if (hasNegative(input)) return bad("out_of_range");
  return inRange(total, []);
}

// The total a valid experience value is saved as, or null. Used to compare a
// "yes" against the number the bot asked to confirm.
export function experienceYears(input: unknown): number | null {
  const r = validateExperience(input);
  return r.ok ? r.value : null;
}

export function validateJobRole(input: string): FieldResult<string> {
  const s = collapse(input);
  if (s.length === 0) return bad("too_short");
  if (s.length > LIMITS.jobRoleMax) return bad("too_long");
  if (s.includes("@") || letterCount(s) === 0) return bad("bad_format");
  if (FILLER.has(wordKey(s))) return bad("filler");
  if (letterCount(s) < 2) return bad("too_short");
  return ok(s);
}

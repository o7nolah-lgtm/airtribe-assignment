// Small text helpers shared by the validators.

// Unicode-normalise, collapse all whitespace to single spaces, trim.
export function collapse(input: string): string {
  return input.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

// collapse() + lowercase: for comparisons that ignore case and spacing.
export function fold(input: string): string {
  return collapse(input).toLowerCase();
}

// Letters (any script), combining marks (Devanagari vowel signs), digits, _.
export function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{L}\p{M}\p{N}_]/u.test(ch);
}

// Letters in any script.
export function letterCount(input: string): number {
  return (input.match(/\p{L}/gu) ?? []).length;
}

// Key for comparing against word lists: lowercase, punctuation removed.
export function wordKey(input: string): string {
  return fold(input)
    .replace(/[\p{P}\p{S}]+/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

// Words people send instead of an answer. Never a valid name or role.
export const FILLER = new Set([
  "ok", "okay", "k", "kk", "okk", "yes", "yeah", "yep", "yup", "ya", "yaa", "haan", "haa", "han", "ha", "hmm",
  "hi", "hii", "hello", "hey", "no", "nah", "nope", "na", "nahi", "idk", "dunno", "sure", "fine", "thanks",
  "thank you", "thx", "my name", "my name is", "name", "nothing", "none", "nil", "null", "test", "abc", "asdf",
]);

// Decimal digits in any script ("५", "௩", "٧", "５") as ASCII digits.
// Unicode encodes every decimal digit (category Nd) in runs of ten, 0 to 9
// in order, so a digit's value is its distance from the start of its run,
// modulo 10. No table per script.
const DECIMAL_DIGIT = /\p{Nd}/u;

function digitValue(ch: string): number {
  const cp = ch.codePointAt(0)!;
  let start = cp;
  while (start > 0 && DECIMAL_DIGIT.test(String.fromCodePoint(start - 1))) start--;
  return (cp - start) % 10;
}

export function asciiDigits(input: string): string {
  return input.replace(/\p{Nd}/gu, (ch) => (ch >= "0" && ch <= "9" ? ch : String(digitValue(ch))));
}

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

import { describe, expect, it } from "vitest";
import { contradicts, valueMatchesQuote } from "./consistency";
import type { ProgramRef } from "./types";

const PROGRAMS: ProgramRef[] = [
  { id: "id-pm", slug: "product-management", name: "Product Management", active: true },
  { id: "id-da", slug: "data-analytics", name: "Data Analytics", active: true },
  { id: "id-ds", slug: "data-science", name: "Data Science", active: true },
];

// valueMatchesQuote() decides verified (true) or unverified (false) for a
// value that is already valid and whose quote is in the message. It compares
// literally: no word lists. Anything it can't tie to the quote is unverified,
// which means saved and echoed back, not rejected (PLAN.md §3). contradicts()
// runs first and rejects only what code can prove wrong.

describe("valueMatchesQuote: email", () => {
  it.each([
    ["priya@gmail.com", "priya@gmail.com", true],
    ["priya@gmail.com", "Priya@Gmail.COM", true],
    ["priya@gmail.com", "mail me at priya@gmail.com", true],
    // spoken forms are no longer converted: unverified, echoed back
    ["priya@gmail.com", "priya at gmail dot com", false],
    ["priya@gmail.com", "priya at the rate gmail dot com", false],
    ["priya_s@gmail.com", "priya underscore s at gmail dot com", false],
    ["priya@gmail.com", "my email is", false],
    ["riya@gmail.com", "priya@gmail.com", false], // tail of a longer address
    ["priya@gmail.com", "priya@gmail.co", false],
    ["priya@gmail.co", "priya@gmail.com", false], // cut short
    ["priya@yahoo.com", "priya@gmail.com", false],
  ])("%s from %j → %s", (value, quote, expected) => {
    expect(valueMatchesQuote("email", value, quote)).toBe(expected);
  });
});

describe("valueMatchesQuote: name", () => {
  it.each([
    ["Riya Sharma", "mera naam riya sharma hai", true],
    ["Riya Sharma", "Riya  Sharma", true],
    ["Riya", "I'm Riya", true],
    ["Riya Sharma", "my name is", false],
    ["Riya", "Priya", false],
    ["Riya Sharma", "Riya", false],
    ["Priya Sharma", "प्रिया शर्मा", false], // transliterated: unverified
  ])("%s from %j → %s", (value, quote, expected) => {
    expect(valueMatchesQuote("name", value, quote)).toBe(expected);
  });
});

describe("valueMatchesQuote: job role", () => {
  it.each([
    ["Software Engineer at Acme", "I'm a software engineer at acme", true],
    ["Fresher", "fresher hoon", true],
    ["Final-year student", "final year student hu", true],
    ["Developer TCS", "main TCS mein developer hoon", true], // any order
    // every word must be in the quote, connecting words included
    ["Developer at TCS", "main TCS mein developer hoon", false],
    ["SDE-2 at Flipkart", "flipkart pe SDE 2 hoon", false],
    ["Software Engineer", "SDE at Acme", false],
    ["Senior Manager at Acme", "manager at acme", false],
    ["Product Manager", "product management padh raha hu", false],
    ["Developer at Acme", "मैं एक्मे में डेवलपर हूँ", false],
  ])("%s from %j → %s", (value, quote, expected) => {
    expect(valueMatchesQuote("jobRole", value, quote)).toBe(expected);
  });
});

describe("valueMatchesQuote: experience is never verified", () => {
  // Code can't read the unit, so even matching digits prove nothing:
  // "6 years" from "6 months" has the right digit and the wrong value.
  it.each([
    [{ years: 3, months: 0 }, "3 years"],
    [{ years: 6, months: 0 }, "6 months"],
    [{ years: 1, months: 6 }, "1 year 6 months"],
    [{ years: 0, months: 0 }, "fresher"],
    [{ min: { years: 3, months: 0 }, max: { years: 4, months: 0 } }, "3-4 saal"],
  ])("%j from %j → unverified", (value, quote) => {
    expect(valueMatchesQuote("experience", value, quote)).toBe(false);
  });
});

// contradicts() rejects a value that code can prove wrong, without word lists.
describe("contradicts: email against the emails typed in the message", () => {
  it.each([
    // the user's case: typed riya@gmail.com, LLM returned priya@gmail.com
    ["priya@gmail.com", "my email is riya@gmail.com", true],
    ["riya@gmail.com", "my email is riya@gmail.com", false],
    ["riya@gmail.com", "Riya@Gmail.COM.", false],
    ["riya@gmail.com", "(riya@gmail.com)", false],
    ["riya@gmail.com", "email: riya@gmail.com, phone same", false],
    ["riya@gmail.com", "email:riya@gmail.com", false], // no space after the colon
    ["riya@gmail.com", "<riya@gmail.com>", false],
    ["riya@y.com", "riya@x.com\nsorry, riya@y.com", false], // any typed one
    ["riya@z.com", "riya@x.com\nsorry, riya@y.com", true],
    // an incomplete typed address still counts: the LLM must not complete it
    ["riya@gmail.com", "riya@gmail", true],
    // nothing typed: code can't prove anything, so no contradiction
    ["riya.sharma@gmail.com", "riya dot sharma at gmail dot com", false],
    ["priya.sharma@gmail.com", "riya dot sharma at gmail dot com", false],
    ["riya@gmail.com", "riya at the rate gmail dot com", false],
  ])("%s with message %j → %s", (value, message, expected) => {
    expect(contradicts("email", value, "irrelevant", message)).toBe(expected);
  });
});

describe("contradicts: experience against the digits in its quote", () => {
  it.each([
    // the user's case: "3 years" returned as 5
    [{ years: 5, months: 0 }, "3 years", true],
    [{ years: 3, months: 0 }, "3 years", false],
    [{ years: 3, months: 0 }, "13 years", true], // 13 is not 3
    [{ years: 1.5, months: 0 }, "1.5 saal", false],
    [{ years: 1.5, months: 0 }, "1.5 years", false],
    [{ years: 1, months: 6 }, "1.5 years", false], // the total is what's written
    [{ years: 1, months: 5 }, "1.5 years", true],
    [{ years: 1, months: 0 }, "1.5 years", true], // 1.5 is not 1, nor 1 and 5
    [{ years: 0, months: 6 }, "0.5 years", false],
    [{ years: 0.5, months: 0 }, "6 months", true], // converted by the LLM: still rejected
    [{ years: 1, months: 6 }, "1 year 6 months", false],
    [{ years: 1, months: 5 }, "1 year 6 months", true],
    [{ years: 0, months: 6 }, "6 months", false],
    [{ years: 0, months: 18 }, "18 months", false],
    // digits match, unit unread: not a contradiction, but still unverified
    [{ years: 6, months: 0 }, "6 months", false],
    [{ years: 0, months: 0 }, "0 years", false],
    [{ years: 0, months: 0 }, "2 years", true], // zero from a quote that says 2
    [{ min: { years: 3, months: 0 }, max: { years: 4, months: 0 } }, "3-4 saal", false],
    [{ min: { years: 3, months: 0 }, max: { years: 5, months: 0 } }, "3-4 saal", true],
    [{ min: { years: 0, months: 6 }, max: { years: 0, months: 8 } }, "6-8 months", false],
    // no digits in the quote: code can't prove anything
    [{ years: 3, months: 0 }, "teen saal", false],
    [{ years: 8, months: 0 }, "मुझे तीन साल का अनुभव है", false],
    [{ years: 0, months: 0 }, "fresher", false],
  ])("%j from %j → %s", (value, quote, expected) => {
    expect(contradicts("experience", value, quote, `I said ${quote}`)).toBe(expected);
  });
});

// Digits in any script count, by Unicode (decimal digit, Nd), not by a list.
describe("contradicts: experience digits in other scripts", () => {
  it.each([
    ["Devanagari", "५ वर्षे", "५", { years: 5, months: 0 }, { years: 9, months: 0 }],
    ["Devanagari, two digits and a decimal", "१२.५ साल", "१२.५", { years: 12.5, months: 0 }, { years: 2.5, months: 0 }],
    ["Tamil", "௩ வருடம்", "௩", { years: 3, months: 0 }, { years: 7, months: 0 }],
    ["Bengali", "৪ বছর", "৪", { years: 4, months: 0 }, { years: 1, months: 0 }],
    ["Gujarati", "૬ મહિના", "૬", { years: 0, months: 6 }, { years: 0, months: 8 }],
    ["Arabic-Indic", "٧ سنوات", "٧", { years: 7, months: 0 }, { years: 1, months: 0 }],
    ["mixed scripts in a range", "३-4 saal", "३-4", { min: { years: 3, months: 0 }, max: { years: 4, months: 0 } }, { min: { years: 3, months: 0 }, max: { years: 6, months: 0 } }],
  ])("%s: %j", (_script, quote, _digits, right, wrong) => {
    expect(contradicts("experience", right, quote, `I said ${quote}`)).toBe(false);
    expect(contradicts("experience", wrong, quote, `I said ${quote}`)).toBe(true);
  });

  it("a zero in another script is a written zero; another digit is not", () => {
    expect(contradicts("experience", { years: 0, months: 0 }, "० वर्ष", "० वर्ष")).toBe(false);
    expect(contradicts("experience", { years: 0, months: 0 }, "२ वर्ष", "२ वर्ष")).toBe(true);
  });
});

describe("contradicts: other fields are never contradicted by code", () => {
  it.each([
    ["name", "Priya", "Riya"],
    ["jobRole", "Senior Manager", "dev hu"],
    ["program", "Data Science", "PM course"],
  ] as const)("%s", (field, value, quote) => {
    expect(contradicts(field, value, quote, quote)).toBe(false);
  });
});

describe("valueMatchesQuote: program", () => {
  it.each([
    ["PM", "PM course chahiye", true],
    ["Product Management", "PM course chahiye", true],
    ["Data Analytics", "data analytics wala course", true],
    ["data course", "data course", true],
    ["Data Science", "PM course", false],
    ["Product Management", "I want to know about your courses", false],
  ])("%s from %j → %s", (value, quote, expected) => {
    expect(valueMatchesQuote("program", value, quote, PROGRAMS)).toBe(expected);
  });
});

import { describe, expect, it } from "vitest";
import { checkSource, quoteAppears } from "./quote";
import type { PendingQuestion } from "./types";

describe("quoteAppears: the quoted words are in the message", () => {
  it.each([
    // [case, message, quote, expected]
    ["case is ignored", "mera naam Riya Sharma hai", "riya sharma", true],
    ["spacing is ignored", "mera naam Riya Sharma hai", "Riya  Sharma", true],
    ["spacing in the message is ignored", "mera naam   Riya\nSharma hai", "Riya Sharma", true],
    ["end punctuation on the quote is ignored", "email is riya@gmail.com.", "riya@gmail.com.", true],
    ["quote without the message's trailing period", "email is riya@gmail.com.", "riya@gmail.com", true],
    ["whole words only: Riya is not in Priya", "I'm Priya", "Riya", false],
    ["whole words only: 3 is not in 13", "I have 13 years", "3", false],
    ["a bare answer to the bot's question", "3", "3", true],
    ["later message in a batch", "riya@x.com\nsorry riya@y.com", "riya@y.com", true],
    ["not in this message", "hi", "Riya", false],
    ["empty quote", "anything", "", false],
    ["only punctuation", "ok.", ".", false],
    ["spoken email kept as the user typed it", "riya at gmail dot com", "riya at gmail dot com", true],
    ["Hinglish experience", "3-4 saal ka experience hai", "3-4 saal", true],
    ["Devanagari name", "मेरा नाम प्रिया शर्मा है", "प्रिया शर्मा", true],
    ["quote starting with +", "call +91 98765 43210 please", "+91 98765 43210", true],
    ["punctuation inside the quote must match", "riya_sharma@gmail.com", "riya.sharma@gmail.com", false],
  ])("%s", (_case, message, quote, expected) => {
    expect(quoteAppears(message, quote)).toBe(expected);
  });
});

describe("checkSource: quote or confirmation", () => {
  const confirmEmail: PendingQuestion = { kind: "confirm", field: "email", value: "riya@x.com" };

  it("passes a quote that is in the message", () => {
    expect(checkSource("name", "Riya", { kind: "quote", quote: "Riya" }, "I'm Riya", null)).toEqual({ ok: true });
  });

  it("rejects a quote that isn't in the message", () => {
    expect(checkSource("name", "Riya", { kind: "quote", quote: "Riya" }, "hi", null)).toEqual({
      ok: false,
      reason: "not_in_message",
    });
  });

  it.each([
    ["yes", "yes"],
    ["haan", "haan"],
  ])("passes a confirmation (%s) of exactly what the bot asked", (_case, message) => {
    expect(checkSource("email", "riya@x.com", { kind: "confirmation" }, message, confirmEmail)).toEqual({ ok: true });
  });

  it("compares confirmed text values ignoring case and spacing", () => {
    expect(checkSource("email", " Riya@X.com ", { kind: "confirmation" }, "yes", confirmEmail)).toEqual({ ok: true });
  });

  it.each([
    ["a different field than the bot asked", "name", "Riya", confirmEmail],
    ["a different value than the bot asked", "email", "riya@z.com", confirmEmail],
    ["no pending question", "email", "riya@x.com", null],
    ["the bot asked for fields, not a confirmation", "email", "riya@x.com", { kind: "fields", fields: ["email"] }],
  ] as const)("rejects a confirmation for %s", (_case, field, value, pending) => {
    expect(checkSource(field, value, { kind: "confirmation" }, "yes", pending as PendingQuestion | null)).toEqual({
      ok: false,
      reason: "bad_confirmation",
    });
  });

  it("confirms experience given as years and months against the total the bot asked about", () => {
    const pending: PendingQuestion = { kind: "confirm", field: "experience", value: 1.5 };
    const yes = (value: unknown) => checkSource("experience", value, { kind: "confirmation" }, "haan", pending);
    expect(yes({ years: 1, months: 6 })).toEqual({ ok: true });
    expect(yes({ years: 0, months: 18 })).toEqual({ ok: true });
    expect(yes({ years: 2, months: 0 })).toEqual({ ok: false, reason: "bad_confirmation" });
    expect(yes(1.5)).toEqual({ ok: false, reason: "bad_confirmation" }); // bare numbers aren't experience any more
  });
});

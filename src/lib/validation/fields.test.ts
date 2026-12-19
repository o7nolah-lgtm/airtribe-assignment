import { describe, expect, it } from "vitest";
import { validateEmail, validateExperience, validateJobRole, validateName, validatePhone } from "./fields";
import type { ProgramRef } from "./types";

const PROGRAMS: ProgramRef[] = [
  { id: "p1", slug: "product-management", name: "Product Management", active: true },
  { id: "p2", slug: "data-analytics", name: "Data Analytics", active: true },
];

const ok = <T>(value: T, flags: string[] = []) => ({ ok: true, value, flags });
const bad = (reason: string) => ({ ok: false, reason });

describe("validateName", () => {
  it.each([
    ["Riya Sharma", ok("Riya Sharma")],
    ["  riya   sharma ", ok("riya sharma")], // spaces cleaned, case kept
    ["Riya", ok("Riya", ["single_word"])],
    ["Dr. A. P. J. Rao", ok("Dr. A. P. J. Rao")],
    ["Anne-Marie O'Neil", ok("Anne-Marie O'Neil")],
    ["Anne-Marie O’Neil", ok("Anne-Marie O’Neil")], // curly apostrophe from phones
    ["प्रिया शर्मा", ok("प्रिया शर्मा")],
    ["Sanjay Kumar Reddy Venkata", ok("Sanjay Kumar Reddy Venkata")],
  ])("accepts %j", (input, expected) => {
    expect(validateName(input, PROGRAMS)).toEqual(expected);
  });

  it.each([
    ["ok", "filler"],
    ["OK!", "filler"],
    ["yes", "filler"],
    ["haan", "filler"],
    ["hi", "filler"],
    ["no", "filler"],
    ["idk", "filler"],
    ["my name is", "filler"],
    ["Riya123", "bad_format"],
    ["riya@gmail.com", "bad_format"],
    ["R", "too_short"],
    ["", "too_short"],
    ["A".repeat(81), "too_long"],
    ["Data Analytics", "is_program"],
    ["product management", "is_program"],
  ])("rejects %j as %s", (input, reason) => {
    expect(validateName(input, PROGRAMS)).toEqual(bad(reason));
  });
});

describe("validateEmail", () => {
  it.each([
    ["riya@gmail.com", "riya@gmail.com"],
    ["riya+test@gmail.com", "riya+test@gmail.com"],
    ["riya@sub.domain.co.in", "riya@sub.domain.co.in"],
    ["Riya.Sharma@Example.COM", "riya.sharma@example.com"],
    [" riya@gmail.com ", "riya@gmail.com"],
    ["riya@gmial.com", "riya@gmial.com"], // no typo hints
  ])("accepts %j as %j", (input, value) => {
    expect(validateEmail(input)).toEqual(ok(value));
  });

  it.each([
    ["riya@gmail", "bad_format"],
    ["riya gmail.com", "bad_format"],
    ["riya @gmail.com", "bad_format"],
    ["riya@@gmail.com", "bad_format"],
    ["riya@gmail.c", "bad_format"],
    ["riya..sharma@gmail.com", "bad_format"],
    [".riya@gmail.com", "bad_format"],
    ["riya at gmail dot com", "bad_format"], // the LLM must normalise first
    ["", "bad_format"],
    [`${"a".repeat(245)}@gmail.com`, "too_long"], // 255 characters
  ])("rejects %j as %s", (input, reason) => {
    expect(validateEmail(input)).toEqual(bad(reason));
  });
});

describe("validatePhone", () => {
  it.each([
    ["+91 98765 43210", "+919876543210"],
    ["9876543210", "+919876543210"],
    ["09876543210", "+919876543210"],
    ["+91-98765-43210", "+919876543210"],
    ["+1 213 373 4253", "+12133734253"],
  ])("accepts %j as %s", (input, value) => {
    expect(validatePhone(input)).toEqual(ok(value));
  });

  it.each(["12345", "+91 98765 4321", "+91 98765 432100", "+91 00000 00000", "abc", ""])("rejects %j", (input) => {
    expect(validatePhone(input)).toEqual(bad("bad_format"));
  });

  it("accepts a valid Indian landline (WhatsApp Business can use one)", () => {
    expect(validatePhone("+91 12345 67890")).toEqual(ok("+911234567890"));
  });
});

describe("validateExperience", () => {
  // The LLM returns years and months separately; code does the maths.
  it.each([
    [{ years: 3, months: 0 }, 3],
    [{ years: 1, months: 6 }, 1.5],
    [{ years: 0, months: 6 }, 0.5],
    [{ years: 0, months: 18 }, 1.5],
    [{ years: 2.5, months: 0 }, 2.5],
    [{ years: 0, months: 3 }, 0.25],
    [{ years: 0, months: 4 }, 0.33],
    [{ years: 0, months: 1 }, 0.08],
    [{ years: 0, months: 0 }, 0],
    [{ years: 50, months: 0 }, 50],
    [{ years: 1.555, months: 0 }, 1.56],
    [{ years: 2.004, months: 0 }, 2],
    [{ years: 2, months: null }, 2], // null or missing counts as 0
    [{ months: 6 }, 0.5],
  ])("accepts %j as %j", (input, value) => {
    expect(validateExperience(input)).toEqual(ok(value));
  });

  it("takes the lower end of a range and flags it", () => {
    expect(validateExperience({ min: { years: 3, months: 0 }, max: { years: 4, months: 0 } })).toEqual(
      ok(3, ["range_lower_bound"]),
    );
    expect(validateExperience({ min: { years: 0, months: 6 }, max: { years: 1, months: 0 } })).toEqual(
      ok(0.5, ["range_lower_bound"]),
    );
  });

  it.each([
    [{ years: 50, months: 2 }, "out_of_range"],
    [{ years: 49, months: 13 }, "out_of_range"],
    [{ years: -1, months: 0 }, "out_of_range"],
    [{ years: 2, months: -6 }, "out_of_range"],
    [{ min: { years: 49, months: 0 }, max: { years: 55, months: 0 } }, "ok-lower-bound"],
    [{ min: { years: 51, months: 0 }, max: { years: 60, months: 0 } }, "out_of_range"],
    [{ min: { years: 4, months: 0 }, max: { years: 3, months: 0 } }, "bad_format"],
    [{ min: { years: 3, months: 0 }, max: { years: "4", months: 0 } }, "bad_format"],
    [{ years: null, months: null }, "bad_format"],
    [{}, "bad_format"],
    [{ years: Number.NaN, months: 0 }, "bad_format"],
    [{ years: Number.POSITIVE_INFINITY, months: 0 }, "bad_format"],
    [{ years: "3", months: 0 }, "bad_format"],
    [3, "bad_format"], // a bare number is no longer accepted: years and months are separate
    ["three", "bad_format"],
    [null, "bad_format"],
  ])("handles %j", (input, expected) => {
    if (expected === "ok-lower-bound") {
      expect(validateExperience(input)).toEqual(ok(49, ["range_lower_bound"]));
    } else {
      expect(validateExperience(input)).toEqual(bad(expected));
    }
  });
});

describe("validateJobRole", () => {
  it.each([
    ["Software Engineer at Acme", "Software Engineer at Acme"],
    ["Final-year student", "Final-year student"],
    ["Fresher", "Fresher"],
    ["SDE-2", "SDE-2"],
    ["  Data   Analyst ", "Data Analyst"],
  ])("accepts %j", (input, value) => {
    expect(validateJobRole(input)).toEqual(ok(value));
  });

  it.each([
    ["yes", "filler"],
    ["ok", "filler"],
    ["5", "bad_format"],
    ["riya@gmail.com", "bad_format"],
    ["a", "too_short"],
    ["", "too_short"],
    ["A".repeat(121), "too_long"],
  ])("rejects %j as %s", (input, reason) => {
    expect(validateJobRole(input)).toEqual(bad(reason));
  });
});

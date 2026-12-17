import { describe, expect, it } from "vitest";
import { validateExtraction, type ValidationContext } from "./extraction";
import type { ProgramRef } from "./types";

const PROGRAMS: ProgramRef[] = [
  { id: "id-pm", slug: "product-management", name: "Product Management", active: true },
  { id: "id-da", slug: "data-analytics", name: "Data Analytics", active: true },
  { id: "id-ds", slug: "data-science", name: "Data Science", active: true },
];

const ctx = (messageText: string, extra: Partial<ValidationContext> = {}): ValidationContext => ({
  messageText,
  pendingQuestion: null,
  programs: PROGRAMS,
  ...extra,
});
const q = (quote: string) => ({ kind: "quote" as const, quote });

describe("validateExtraction", () => {
  it("accepts every valid detail from one message", () => {
    const msg = "I'm Riya Sharma, riya@example.com, 1.5 saal, Analyst at Acme, PM course chahiye";
    const r = validateExtraction(
      {
        name: { value: "Riya Sharma", source: q("Riya Sharma") },
        email: { value: "riya@example.com", source: q("riya@example.com") },
        experience: { value: { years: 1.5, months: 0 }, source: q("1.5 saal") },
        jobRole: { value: "Analyst at Acme", source: q("Analyst at Acme") },
        program: { value: "PM", source: q("PM course") },
      },
      ctx(msg),
    );
    expect(r.accepted).toEqual({
      name: "Riya Sharma",
      email: "riya@example.com",
      yearsExperience: 1.5,
      jobRole: "Analyst at Acme",
      programId: "id-pm",
    });
    expect(r.rejected).toEqual([]);
    expect(r.flags).toEqual([]);
    // experience is never verified: it is always echoed back
    expect(r.unverified).toEqual([{ field: "experience", value: 1.5, quote: "1.5 saal" }]);
  });

  it("keeps the valid name when the email in the same message is bad", () => {
    const r = validateExtraction(
      {
        name: { value: "Riya Sharma", source: q("Riya Sharma") },
        email: { value: "riya@gmail", source: q("riya@gmail") },
      },
      ctx("Riya Sharma here, riya@gmail"),
    );
    expect(r.accepted).toEqual({ name: "Riya Sharma" });
    expect(r.rejected).toEqual([{ field: "email", value: "riya@gmail", reason: "bad_format" }]);
  });

  it("rejects a valid email whose quote isn't in the message", () => {
    const r = validateExtraction(
      { email: { value: "riya@example.com", source: q("riya@example.com") } },
      ctx("my email is the same as before"),
    );
    expect(r.accepted).toEqual({});
    expect(r.rejected).toEqual([{ field: "email", value: "riya@example.com", reason: "not_in_message" }]);
  });

  it("rejects an email that isn't one the user typed", () => {
    const r = validateExtraction(
      { email: { value: "priya@gmail.com", source: q("my email is") } },
      ctx("my email is riya@gmail.com"),
    );
    expect(r.accepted).toEqual({});
    expect(r.unverified).toEqual([]);
    expect(r.rejected).toEqual([{ field: "email", value: "priya@gmail.com", reason: "mismatch" }]);
  });

  it("accepts the typed email even when the LLM quoted only the words around it", () => {
    const r = validateExtraction(
      { email: { value: "riya@gmail.com", source: q("my email is") } },
      ctx("my email is riya@gmail.com"),
    );
    expect(r.accepted).toEqual({ email: "riya@gmail.com" });
    expect(r.unverified).toEqual([{ field: "email", value: "riya@gmail.com", quote: "my email is" }]);
  });

  it("rejects experience whose digits don't match the quote", () => {
    const r = validateExtraction(
      { experience: { value: { years: 5, months: 0 }, source: q("3 years") } },
      ctx("I have 3 years"),
    );
    expect(r.accepted).toEqual({});
    expect(r.unverified).toEqual([]);
    expect(r.rejected).toEqual([{ field: "experience", value: { years: 5, months: 0 }, reason: "mismatch" }]);
  });

  it("keeps experience unverified even when the digits match, because the unit isn't read", () => {
    const r = validateExtraction(
      { experience: { value: { years: 6, months: 0 }, source: q("6 months") } },
      ctx("6 months internship"),
    );
    expect(r.accepted).toEqual({ yearsExperience: 6 });
    expect(r.unverified).toEqual([{ field: "experience", value: 6, quote: "6 months" }]);
    expect(r.rejected).toEqual([]);
  });

  it.each([
    ["as years", { years: 1.5, months: 0 }],
    ["split into years and months", { years: 1, months: 6 }],
  ])("reads \"1.5 years\" typed with a decimal as 1.5 (%s)", (_how, value) => {
    const r = validateExtraction(
      { experience: { value, source: q("1.5 years") } },
      ctx("I have 1.5 years of experience"),
    );
    expect(r.rejected).toEqual([]);
    expect(r.accepted).toEqual({ yearsExperience: 1.5 });
    expect(r.unverified).toEqual([{ field: "experience", value: 1.5, quote: "1.5 years" }]);
  });

  it("adds years and months: 1 year 6 months is 1.5", () => {
    const r = validateExtraction(
      { experience: { value: { years: 1, months: 6 }, source: q("1 year 6 months") } },
      ctx("1 year 6 months at Acme"),
    );
    expect(r.accepted).toEqual({ yearsExperience: 1.5 });
    expect(r.rejected).toEqual([]);
  });

  it("rejects a confirmed email when the same message types a different one", () => {
    const pending = { kind: "confirm" as const, field: "email" as const, value: "riya@x.com" };
    const r = validateExtraction(
      { email: { value: "riya@x.com", source: { kind: "confirmation" } } },
      ctx("yes but use riya@y.com", { pendingQuestion: pending }),
    );
    expect(r.accepted).toEqual({});
    expect(r.rejected).toEqual([{ field: "email", value: "riya@x.com", reason: "mismatch" }]);
  });

  it("saves Hindi, Tamil and Marathi answers as unverified instead of rejecting them", () => {
    const r = validateExtraction(
      {
        jobRole: { value: "Developer at Acme", source: q("मैं एक्मे में डेवलपर हूँ") },
        experience: { value: { years: 3, months: 0 }, source: q("மூன்று வருட அனுபவம்") },
        name: { value: "Sachin Patil", source: q("माझं नाव सचिन पाटील") },
      },
      ctx("मैं एक्मे में डेवलपर हूँ. மூன்று வருட அனுபவம். माझं नाव सचिन पाटील"),
    );
    expect(r.accepted).toEqual({ jobRole: "Developer at Acme", yearsExperience: 3, name: "Sachin Patil" });
    expect(r.unverified.map((u) => u.field)).toEqual(["name", "experience", "jobRole"]);
    expect(r.rejected).toEqual([]);
  });

  it("an invalid value is rejected, not unverified, even when it isn't in its quote", () => {
    const r = validateExtraction(
      { email: { value: "priya@gmail", source: q("my email is") } },
      ctx("my email is priya at gmail"),
    );
    expect(r.accepted).toEqual({});
    expect(r.unverified).toEqual([]);
    expect(r.rejected).toEqual([{ field: "email", value: "priya@gmail", reason: "bad_format" }]);
  });

  it("a quote that isn't in the message is still rejected", () => {
    const r = validateExtraction(
      { email: { value: "priya@gmail.com", source: q("priya@gmail.com") } },
      ctx("my email is riya@example.com"),
    );
    expect(r.accepted).toEqual({});
    expect(r.unverified).toEqual([]);
    expect(r.rejected).toEqual([{ field: "email", value: "priya@gmail.com", reason: "not_in_message" }]);
  });

  it("the unverified value is the normalised one that gets saved", () => {
    const r = validateExtraction(
      { email: { value: "Priya@Gmail.com ", source: q("priya at gmail dot com") } },
      ctx("priya at gmail dot com"),
    );
    expect(r.accepted).toEqual({ email: "priya@gmail.com" });
    expect(r.unverified).toEqual([{ field: "email", value: "priya@gmail.com", quote: "priya at gmail dot com" }]);
  });

  it("does not check a confirmed value against a quote (there is none)", () => {
    const pending = { kind: "confirm" as const, field: "experience" as const, value: 3 };
    const r = validateExtraction(
      { experience: { value: { years: 3, months: 0 }, source: { kind: "confirmation" } } },
      ctx("haan", { pendingQuestion: pending }),
    );
    expect(r.accepted).toEqual({ yearsExperience: 3 });
    expect(r.unverified).toEqual([]); // a "yes" to the exact value is the one way experience is verified
  });

  it("returns nothing when every detail is null or missing", () => {
    const r = validateExtraction({ name: null, email: null, experience: undefined }, ctx("hello"));
    expect(r).toEqual({ accepted: {}, flags: [], rejected: [], unverified: [] });
  });

  it("lists every rejection with field, value and reason", () => {
    const r = validateExtraction(
      {
        name: { value: "ok", source: q("ok") },
        experience: { value: { years: 60, months: 0 }, source: q("60") },
        jobRole: { value: "yes", source: q("yes") },
        program: { value: "MBA", source: q("MBA") },
      },
      ctx("ok 60 yes MBA"),
    );
    expect(r.accepted).toEqual({});
    expect(r.rejected).toEqual([
      { field: "name", value: "ok", reason: "filler" },
      { field: "experience", value: { years: 60, months: 0 }, reason: "out_of_range" },
      { field: "jobRole", value: "yes", reason: "filler" },
      { field: "program", value: "MBA", reason: "unknown_program" },
    ]);
  });

  it("returns the candidates for an ambiguous program", () => {
    const r = validateExtraction({ program: { value: "data course", source: q("data course") } }, ctx("data course"));
    expect(r.rejected).toHaveLength(1);
    expect(r.rejected[0]).toMatchObject({ field: "program", reason: "ambiguous_program" });
    expect(r.rejected[0]!.candidates!.sort()).toEqual(["data-analytics", "data-science"]);
  });

  it("passes flags through: single-word name and experience range", () => {
    const r = validateExtraction(
      {
        name: { value: "Riya", source: q("Riya") },
        experience: { value: { min: { years: 3, months: 0 }, max: { years: 4, months: 0 } }, source: q("3-4 saal") },
      },
      ctx("Riya, 3-4 saal"),
    );
    expect(r.accepted).toEqual({ name: "Riya", yearsExperience: 3 });
    expect(r.flags).toEqual([
      { field: "name", flag: "single_word" },
      { field: "experience", flag: "range_lower_bound" },
    ]);
  });

  it("accepts a confirmed value only for the question the bot asked", () => {
    const pending = { kind: "confirm" as const, field: "email" as const, value: "riya@example.com" };
    const confirmed = validateExtraction(
      { email: { value: "riya@example.com", source: { kind: "confirmation" } } },
      ctx("haan", { pendingQuestion: pending }),
    );
    expect(confirmed.accepted).toEqual({ email: "riya@example.com" });
    expect(confirmed.unverified).toEqual([]); // a confirmed value is verified

    const wrongField = validateExtraction(
      { name: { value: "Riya", source: { kind: "confirmation" } } },
      ctx("haan", { pendingQuestion: pending }),
    );
    expect(wrongField.rejected).toEqual([{ field: "name", value: "Riya", reason: "bad_confirmation" }]);
  });

  it("checks the quote against the combined text of a batched turn", () => {
    const r = validateExtraction(
      { email: { value: "riya@y.com", source: q("riya@y.com") } },
      ctx("riya@x.com\nsorry, riya@y.com"),
    );
    expect(r.accepted).toEqual({ email: "riya@y.com" });
  });

  it("rejects a program name given as a person's name", () => {
    const r = validateExtraction(
      { name: { value: "Data Analytics", source: q("Data Analytics") } },
      ctx("Data Analytics"),
    );
    expect(r.rejected).toEqual([{ field: "name", value: "Data Analytics", reason: "is_program" }]);
  });
});

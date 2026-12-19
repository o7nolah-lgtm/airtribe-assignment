import { describe, expect, it } from "vitest";
import { toUnderstanding } from "../src/lib/llm/extractor";
import { EXTRACTION_SYSTEM_PROMPT, type ExtractionOutput } from "../src/lib/llm/extraction-prompt";
import { CASES, EVAL_PROGRAMS, type Expect } from "./cases";
import { Budget, languageOk, percentile, scoreTurn, summarize, type TurnResult } from "./score";
import { turnInputs } from "./turns";

const programs = EVAL_PROGRAMS.map((p) => ({ ...p }));
const TICKET = { id: "row-t1", publicId: "TKT-2001", conversationId: "eval", category: "payment" as const, summary: "x" };

function output(over: Partial<ExtractionOutput> = {}, details: Partial<ExtractionOutput["details"]> = {}): ExtractionOutput {
  return {
    language: "English", intents: [], wrong_fields: [], refused_fields: [], program_change: null, issues: [],
    details: { name: null, email: null, experience: null, job_role: null, program: null, ...details },
    ...over,
  };
}
const said = (value: string, quote: string) => ({ value, quote, from_confirmation: false });
const understood = (user: string, out: ExtractionOutput) => ({
  ok: true as const,
  language: out.language,
  understanding: toUnderstanding(out, { messageText: user, pendingQuestion: null, programs, allOpenTickets: [TICKET] }),
});
const score = (expect: Expect, user: string, out: ExtractionOutput) =>
  scoreTurn(expect, understood(user, out), { user, tickets: [TICKET] });
const failing = (r: ReturnType<typeof score>) => r.checks.filter((c) => !c.ok).map((c) => c.part);

describe("the eval cases", () => {
  const messages = CASES.flatMap((c) => c.turns.map((t) => ({ c, user: t.user })));

  it("has at least 40 messages, unique ids and exactly 10 holdout cases", () => {
    expect(messages.length).toBeGreaterThanOrEqual(40);
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    expect(CASES.filter((c) => c.holdout)).toHaveLength(10);
  });

  it("covers all five languages, with Hinglish the most", () => {
    const count = (l: string) => messages.filter((m) => m.c.lang === l).length;
    for (const l of ["English", "Hinglish", "Hindi", "Tamil", "Marathi"]) expect(count(l), l).toBeGreaterThanOrEqual(5);
    expect(count("Hinglish")).toBeGreaterThan(count("English"));
  });

  it("covers the kinds asked for", () => {
    const tags = new Set(CASES.flatMap((c) => c.tags));
    for (const t of ["mixed", "correction", "refusal", "vague", "refund", "injection", "multi-turn", "nudge", "off-topic", "rude"]) expect(tags, t).toContain(t);
    expect(CASES.filter((c) => c.turns.length > 1).length).toBeGreaterThanOrEqual(3);
  });

  it("reuses no message from the prompt", () => {
    const prompt = EXTRACTION_SYSTEM_PROMPT.toLowerCase();
    const quoted = new Set([...EXTRACTION_SYSTEM_PROMPT.matchAll(/"([^"]+)"/g)].map((m) => m[1]!.toLowerCase().trim()));
    for (const { user } of messages) {
      const u = user.toLowerCase().trim();
      expect(quoted.has(u), user).toBe(false);
      if (u.length >= 8) expect(prompt.includes(u), user).toBe(false);
    }
  });

  it("reuses none of the earlier verifier test messages", () => {
    const earlier = [
      "mera email rohit.verma@gmail.com hai", "3 years in total", "6 months of internship, that's all", "3 saal ka exp hai",
      "2.5 saal ho gaye kaam karte", "6 mahine ka experience hai", "मुझे 3 साल का अनुभव है", "acme me dev hu", "chhe mahine", "teen saal",
    ];
    for (const { user } of messages) expect(earlier.map((e) => e.toLowerCase())).not.toContain(user.toLowerCase());
  });
});

describe("turnInputs: each turn's context comes from the case", () => {
  const chat = CASES.find((c) => c.id === "chat-hi-lead")!;
  const [t1, t2, t3] = turnInputs(chat);

  it("the chat so far ends with the bot's question", () => {
    expect(t1!.recentChat).toEqual([]);
    expect(t2!.recentChat.map((m) => m.role)).toEqual(["user", "bot"]);
    expect(t3!.recentChat.at(-1)).toEqual({ role: "bot", text: "Could you share your email and your years of work experience?" });
    expect(t3!.pendingQuestion).toEqual({ kind: "fields", fields: ["email", "experience"] });
  });

  it("details we have are the expected values from earlier turns, never the model's", () => {
    expect(t1!.known.programId).toBeNull();
    expect(t2!.known.programId).toBe("frontend-engineering");
    expect(t3!.known).toMatchObject({ name: "Nikhil Bansal", programId: "frontend-engineering", email: null });
  });

  it("a case's own known details are used", () => {
    const [t] = turnInputs(CASES.find((c) => c.id === "hi-email-correction")!);
    expect(t!.known.email).toBe("sneha.p@example.com");
  });
});

describe("scoreTurn", () => {
  const user = "Hi, I'm Asha Menon, 2 years as a support agent at Zoho. Product Management please.";
  const full = output({ intents: ["lead_interest", "greeting"] }, {
    name: said("Asha Menon", "Asha Menon"),
    experience: { value: { from: { years: 2, months: 0 }, to: null }, quote: "2 years", from_confirmation: false },
    job_role: said("Support agent at Zoho", "support agent at Zoho"),
    program: said("Product Management", "Product Management"),
  });
  const expectFull: Expect = {
    intents: ["lead_interest"], mayIntents: ["greeting"],
    fields: { name: "asha  menon", experience: 2, jobRole: /support agent.*zoho/i, program: "product-management" },
  };

  it("all right is right; names compare ignoring case and spacing", () => {
    const r = score(expectFull, user, full);
    expect(failing(r)).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it("a missing expected intent, or one that isn't allowed, is wrong", () => {
    expect(failing(score(expectFull, user, { ...full, intents: ["lead_interest", "pricing"] }))).toEqual(["intents"]);
    expect(failing(score(expectFull, user, { ...full, intents: ["greeting"] }))).toEqual(["intents"]);
  });

  it("an extra greeting is never a mistake (\"hey, I have an issue…\")", () => {
    expect(failing(score({ ...expectFull, mayIntents: [] }, user, { ...full, intents: [...full.intents, "greeting"] }))).toEqual([]);
    const issue = score({ intents: ["support_issue"], issues: [{ category: "other", vague: true }] }, "hey I have an issue with my account", output({
      intents: ["greeting", "support_issue"],
      issues: [{ category: "other", summary: "Account issue", details: "Account issue", vague: true, claims_paid: false, program: null, match: "new", ticket: null }],
    }));
    expect(failing(issue)).toEqual([]);
  });

  it("oneOfIntents: at least one of them must be there", () => {
    const want: Expect = { intents: [], oneOfIntents: ["program_question", "lead_interest"], mayIntents: ["greeting"] };
    const u = "which course suits me?";
    expect(score(want, u, output({ intents: ["program_question"] })).ok).toBe(true);
    expect(score(want, u, output({ intents: ["lead_interest", "program_question"] })).ok).toBe(true);
    expect(failing(score(want, u, output({ intents: ["greeting"] })))).toEqual(["intents"]);
    expect(failing(score(want, u, output({ intents: ["off_topic"] })))).toEqual(["intents"]);
  });

  it("a detail that wasn't expected is 'invented'", () => {
    const r = score({ ...expectFull, fields: { ...expectFull.fields, program: null } }, user, full);
    expect(r.checks.find((c) => c.part === "field:program")).toMatchObject({ ok: false, kind: "invented" });
  });

  it("a detail not in the expectation must be empty: strict by default", () => {
    const r = score({ intents: ["lead_interest"], mayIntents: ["greeting"] }, user, full);
    expect(failing(r)).toEqual(["field:name", "field:experience", "field:jobRole", "field:program"]);
  });

  it("'any' skips a field", () => {
    const r = score({ ...expectFull, fields: { ...expectFull.fields, jobRole: "any" } }, user, output({ intents: ["lead_interest"] }, { ...full.details, job_role: null }));
    expect(r.checks.some((c) => c.part === "field:jobRole")).toBe(false);
  });

  it("a value code rejected counts as missed, and shows why", () => {
    const out = output({ intents: ["lead_interest"] }, { ...full.details, experience: { value: { from: { years: 5, months: 0 }, to: null }, quote: "2 years", from_confirmation: false } });
    const c = score(expectFull, user, out).checks.find((x) => x.part === "field:experience")!;
    expect(c).toMatchObject({ ok: false, kind: "missed" });
    expect(c.got).toContain("rejected: mismatch");
  });

  it("a job role with added seniority is wrong, even if the words match", () => {
    const out = output({ intents: ["lead_interest"] }, { ...full.details, job_role: said("Senior support agent at Zoho", "support agent at Zoho") });
    expect(failing(score(expectFull, user, out))).toEqual(["field:jobRole"]);
  });

  it("experience compares the saved years", () => {
    const u = "about 8 months";
    const out = output({ intents: ["lead_interest"] }, { experience: { value: { from: { years: 0, months: 8 }, to: null }, quote: "8 months", from_confirmation: false } });
    expect(score({ intents: ["lead_interest"], fields: { experience: 0.67 } }, u, out).ok).toBe(true);
    expect(score({ intents: ["lead_interest"], fields: { experience: 8 } }, u, out).ok).toBe(false);
  });

  const issue = (over: Partial<ExtractionOutput["issues"][number]> = {}): ExtractionOutput["issues"][number] => ({
    category: "payment", summary: "s", details: "d", vague: false, claims_paid: false, program: null, match: "new", ticket: null, ...over,
  });

  it("issues: category, vague, paid and the ticket match, in either order", () => {
    const u = "charged twice and the recording is missing";
    const want: Expect = { intents: ["support_issue"], issues: [{ category: "payment", claimsPaid: true }, { category: "recording" }] };
    const got = output({ intents: ["support_issue"], issues: [issue({ category: "recording" }), issue({ claims_paid: true })] });
    expect(score(want, u, got).ok).toBe(true);
    expect(score(want, u, output({ intents: ["support_issue"], issues: [issue({ claims_paid: true })] })).ok).toBe(false);
    const same: Expect = { intents: ["support_issue"], issues: [{ match: "same_as:TKT-2001" }] };
    expect(score(same, u, output({ intents: ["support_issue"], issues: [issue({ match: "same_as", ticket: "TKT-2001" })] })).ok).toBe(true);
    expect(score(same, u, output({ intents: ["support_issue"], issues: [issue({ match: "unsure" })] })).ok).toBe(false);
  });

  it("issues: none expected means none; issuesOptional also accepts none", () => {
    const u = "x";
    expect(failing(score({ intents: [] }, u, output({ issues: [issue()] })))).toEqual(["issues"]);
    expect(score({ intents: [], issues: [{ category: "login" }], issuesOptional: true }, u, output()).ok).toBe(true);
  });

  it("refusals and wrong details: must and may", () => {
    const u = "I won't share it";
    const want: Expect = { intents: [], refusedFields: ["email"], mayWrongFields: ["name"] };
    expect(score(want, u, output({ refused_fields: ["email"], wrong_fields: ["name"] })).ok).toBe(true);
    expect(failing(score(want, u, output({ refused_fields: [] })))).toEqual(["refused_fields"]);
    expect(failing(score(want, u, output({ refused_fields: ["email", "name"] })))).toEqual(["refused_fields"]);
  });

  it("a failed call is wrong, with the error kind", () => {
    const r = scoreTurn({ intents: [] }, { ok: false, error: { kind: "timeout", message: "x" } }, { user: "x", tickets: [] });
    expect(r).toMatchObject({ ok: false, intents: null, checks: [{ part: "call", got: "timeout" }] });
  });
});

describe("summaries", () => {
  it("percentile picks the value at that rank", () => {
    expect(percentile([5, 1, 4, 2, 3], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9);
    expect(percentile([], 50)).toBeNull();
  });

  it("counts intents found and extra, fields filled and empty, failures and cost", () => {
    const base = { model: "m", variant: "off", caseId: "c", turn: 0, holdout: false, tags: [], user: "u", understanding: null, language: "Hinglish", latencyMs: 100 };
    const results: TurnResult[] = [
      { ...base, lang: "Hinglish", ok: true, error: null, cost: 0.001,
        intents: { must: ["lead_interest"], may: [], got: ["lead_interest"] },
        checks: [{ part: "intents", ok: true, expected: "", got: "" }, { part: "field:name", ok: true, expected: '"A"', got: '"A"' }] },
      { ...base, lang: "Hinglish", ok: false, error: null, cost: null, holdout: true, latencyMs: 300,
        intents: { must: ["pricing"], may: [], got: ["off_topic"] },
        checks: [{ part: "intents", ok: false, expected: "", got: "" }, { part: "field:name", ok: false, expected: "none", got: '"B"', kind: "invented" }] },
      { ...base, lang: "Tamil", ok: false, error: { kind: "timeout", message: "" }, cost: null, latencyMs: null, language: null,
        intents: null, checks: [{ part: "call", ok: false, expected: "", got: "timeout" }] },
    ];
    const s = summarize("m", results);
    expect(s.turns).toEqual({ right: 1, total: 3 });
    expect(s.holdout).toEqual({ right: 0, total: 1 });
    expect(s.byIntent.get("pricing")!.found).toEqual({ right: 0, total: 1 });
    expect(s.byIntent.get("off_topic")!.extra).toBe(1);
    expect(s.byField.get("name")).toMatchObject({ filled: { right: 1, total: 1 }, empty: { right: 0, total: 1 }, invented: 1 });
    expect(s.byLanguage.get("Tamil")!.turns).toEqual({ right: 0, total: 1 });
    expect(s.failures.get("timeout")).toBe(1);
    expect([s.cost, s.costUnknown]).toEqual([0.001, 2]);
    expect(s.latency).toEqual({ p50: 100, p90: 300, max: 300 });
  });

  it("language names: romanised Tamil may be Tanglish", () => {
    expect(languageOk("Tamil", "Tanglish")).toBe(true);
    expect(languageOk("Hinglish", "Hindi")).toBe(false);
    expect(languageOk("Marathi", null)).toBe(false);
  });
});

describe("Budget", () => {
  it("allows a call only if its worst case still fits, and counts unknown costs at worst case", () => {
    const b = new Budget(1);
    expect(b.canSpend(0.6)).toBe(true);
    b.record(0.5, 0.6);
    expect(b.canSpend(0.5)).toBe(true);
    expect(b.canSpend(0.51)).toBe(false);
    b.record(null, 0.3);
    expect(b.spent).toBeCloseTo(0.8);
  });
});

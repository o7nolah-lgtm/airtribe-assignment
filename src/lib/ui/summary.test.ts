import { describe, expect, it } from "vitest";
import { summarize, type DecisionRecord, type SummaryContext } from "./summary";

const NAMES: Record<string, string> = { pm: "Product Management", da: "Data Analytics" };
const ctx: SummaryContext = { programName: (id) => NAMES[id] ?? "a program", ticketId: (i) => (i === 0 ? "TKT-1004" : null) };

const d = (over: Partial<DecisionRecord>): DecisionRecord => ({
  id: "d1",
  intents: [],
  extracted: { accepted: {}, unverified: [] },
  rejected: [],
  actions: [],
  rulesFired: [],
  outcome: "applied",
  error: null,
  extractionFallback: false,
  replyFallback: false,
  ...over,
});

describe("summarize", () => {
  it("asked about PM, saved the name, asked for email", () => {
    const s = summarize(
      d({
        extracted: { accepted: { name: "Riya Sharma", programId: "pm" }, unverified: [] },
        actions: [
          { type: "PROGRAM_INFO", programId: "pm" },
          { type: "ASK_MISSING", fields: ["email"], rejected: [], explain: [], angle: false },
        ],
        rulesFired: ["9", "2"],
      }),
      ctx,
    );
    expect(s).toBe("Asked about Product Management, saved the name, asked for the email.");
  });

  it("names rejected fields and what was repeated back", () => {
    const s = summarize(
      d({
        extracted: { accepted: { email: "riya@example.com", yearsExperience: 3 }, unverified: [{ field: "experience", value: 3, quote: "3 saal" }] },
        rejected: [{ field: "jobRole", value: "ok", reason: "filler" }],
        actions: [{ type: "ASK_MISSING", fields: ["jobRole"], rejected: [], explain: [], angle: false }],
        rulesFired: ["2", "3a"],
      }),
      ctx,
    );
    expect(s).toBe("Saved the email and experience, rejected the role, asked for the role, repeated the experience back to check.");
  });

  it("a ticket carries its id, and an unverified one says so", () => {
    const ticket = (verified: boolean) =>
      summarize(
        d({
          actions: [{ type: "CREATE_TICKET", issueIndex: 0, category: "payment", summary: "", details: "", verified, claimsPaid: true, programId: null, cohort: null }],
        }),
        ctx,
      );
    expect(ticket(true)).toBe("Created a payment ticket TKT-1004.");
    expect(ticket(false)).toBe("Created an unverified payment ticket TKT-1004.");
  });

  it("a program named without a question is noted, not 'asked about'", () => {
    const s = summarize(d({ extracted: { accepted: { programId: "da" }, unverified: [] }, actions: [{ type: "ASK_MISSING", fields: ["name"], rejected: [], explain: [], angle: false }] }), ctx);
    expect(s).toBe("Noted interest in Data Analytics, asked for the name.");
  });

  it("a failed turn says nothing was saved", () => {
    expect(summarize(d({ outcome: "failed", extracted: null, actions: null, error: "no_credits: 402" }), { ...ctx, failureTitle: "Out of credits" })).toBe(
      "Failed: out of credits, nothing was saved and no reply was sent.",
    );
  });

  it("an extraction fallback and an empty turn still read as a sentence", () => {
    expect(summarize(d({ extracted: null, actions: [{ type: "FALLBACK_STAY" }], extractionFallback: true }), ctx)).toBe(
      "Couldn't read the message, so stayed on the last question.",
    );
    expect(summarize(d({}), ctx)).toBe("Nothing to save or do.");
  });
});

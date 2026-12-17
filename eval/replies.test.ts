import { describe, expect, it } from "vitest";
import type { ExtractionOutput } from "../src/lib/llm/extraction-prompt";
import { toUnderstanding } from "../src/lib/llm/extractor";
import type { ReplyLog } from "../src/lib/llm/reply";
import { draftReply } from "../src/lib/llm/templates";
import { CASES, type EvalCase } from "./cases";
import { enrolledIn, formatReplies, formatReplyReport, formatTurnTimes, neededRatio, replyInputFor, replyRecord, summarizeReplies, type ReplyRecord } from "./replies";
import { turnInputs } from "./turns";

const log = (over: Partial<ReplyLog> = {}): ReplyLog => ({
  model: "m", servedModel: "m", promptVersion: "reply-v2", latencyMs: 5, tokensIn: 1, tokensOut: 1, cost: 0.0001, raw: null, retry: null, fallback: null, ...over,
});
const base = (lang: ReplyRecord["lang"] = "Tamil") => ({ model: "m", caseId: "c", turn: 0, lang, holdout: false, user: "u", language: lang });
const failed = { ok: false as const, error: "timeout" };

function out(over: Partial<ExtractionOutput>): ExtractionOutput {
  return {
    language: "English", intents: [], wrong_fields: [], refused_fields: [], program_change: null, issues: [],
    details: { name: null, email: null, experience: null, job_role: null, program: null }, ...over,
  };
}

describe("the eval's reply input", () => {
  it("every turn of every case gets a decision and a draft, even when extraction failed", () => {
    for (const c of CASES) {
      turnInputs(c).forEach((input, i) => {
        const r = replyInputFor(c, input, failed);
        expect(r.decision.actions.map((a) => a.type), `${c.id}#${i + 1}`).toEqual(["FALLBACK_STAY"]);
        expect(draftReply(r).text.length, `${c.id}#${i + 1}`).toBeGreaterThan(0);
      });
    }
  });

  it("support cases are enrolled in a program they never name; others aren't enrolled", () => {
    const ticket: EvalCase = { id: "t", lang: "English", tags: ["ticket"], turns: [{ user: "x", expect: { intents: [], fields: { program: "product-management" } } }] };
    const lead: EvalCase = { id: "l", lang: "English", tags: ["lead"], turns: [{ user: "x", expect: { intents: [] } }] };
    expect(enrolledIn(ticket)).toBe("data-analytics");
    expect(enrolledIn(lead)).toBeNull();
  });

  it("a new ticket gets a made-up id, and an enrolled learner's issue is filed", () => {
    const c: EvalCase = { id: "t", lang: "English", tags: ["ticket"], turns: [{ user: "My recordings won't play since Monday", expect: { intents: ["support_issue"] } }] };
    const input = turnInputs(c)[0]!;
    const understanding = toUnderstanding(out({
      intents: ["support_issue"],
      issues: [{ category: "recording", summary: "Recordings won't play", details: "Since Monday", vague: false, claims_paid: false, program: null, match: "new", ticket: null }],
    }), { ...input, messageText: c.turns[0]!.user, allOpenTickets: [] });
    const r = replyInputFor(c, input, understanding);
    expect(r.decision.actions.map((a) => a.type)).toContain("CREATE_TICKET");
    expect(r.createdTicketIds).toEqual(["TKT-9001"]);
  });
});

describe("one reply record", () => {
  const c = CASES[0]!;
  const input = replyInputFor(c, turnInputs(c)[0]!, failed);
  const draft = draftReply(input).text;

  it("reworded: no fallback", () => {
    const r = replyRecord(base(), input, { text: "hello", log: log({ raw: JSON.stringify({ reply: "hello" }) }) });
    expect([r.fellBack, r.reason, r.proposed, r.proposedChars]).toEqual([null, null, "hello", 5]);
  });

  it("a failed check keeps the refused reply, the reason and both lengths", () => {
    const long = "த".repeat(draft.length * 2 + 50);
    const r = replyRecord(base(), input, { text: "template", log: log({ raw: JSON.stringify({ reply: long }), fallback: "much longer than the draft" }) });
    expect(r).toMatchObject({ fellBack: "check", reason: "much longer than the draft", proposed: long, proposedChars: long.length, draftChars: draft.trim().length, sent: "template" });
    expect(r.limitChars).toBe(Math.floor(draft.trim().length * 1.6 + 40));
  });

  it("a failed call (no reply came back) is told apart from a failed check", () => {
    const r = replyRecord(base(), input, { text: "template", log: log({ raw: "not json", fallback: "bad_output: x" }) });
    expect([r.fellBack, r.proposed, r.proposedChars]).toEqual(["call", null, null]);
    const t = replyRecord(base(), input, { text: "template", log: log({ raw: null, fallback: "timeout: x" }) });
    expect(t.fellBack).toBe("call");
  });
});

describe("reply summary and report", () => {
  const rec = (lang: ReplyRecord["lang"], draftChars: number, proposedChars: number | null, fellBack: ReplyRecord["fellBack"], reason: string | null): ReplyRecord => ({
    ...base(lang), actions: ["ASK_MISSING"], draft: "d", template: "t", proposed: proposedChars === null ? null : "x".repeat(proposedChars), sent: "s",
    fellBack, reason, draftChars, proposedChars, limitChars: Math.floor(draftChars * 1.6 + 40), latencyMs: 1, cost: 0, tokensOut: 10, extractionMs: null, replyMs: null, turnMs: null,
  });
  const records = [
    rec("Tamil", 100, 150, null, null),
    rec("Tamil", 100, 240, "check", "much longer than the draft"),
    rec("Tamil", 100, 120, "check", "placeholder {{ticket_1}} appears 0 times"),
    rec("English", 100, 90, null, null),
    rec("English", 100, null, "call", "timeout: slow"),
  ];

  it("counts fallbacks per language, check and call apart, and the ratio every reply needs", () => {
    const s = summarizeReplies(records).get("m")!;
    expect(s.get("Tamil")).toMatchObject({ replies: 3, check: 2, call: 0 });
    expect(s.get("English")).toMatchObject({ replies: 2, check: 0, call: 1 });
    expect(s.get("Tamil")!.maxNeeded).toBeCloseTo(2.0); // (240 − 40) / 100
    expect(s.get("Tamil")!.ratio.max).toBeCloseTo(2.4);
    expect(neededRatio(records[4]!)).toBeNull();
  });

  it("lists each failed check with language, reason and length against the draft", () => {
    const report = formatReplyReport(records);
    expect(report).toContain("| Tamil | 3 | 2 (67%) | 0 (0%) |");
    expect(report).toContain("Tamil · much longer than the draft · reply 240 chars, draft 100 (2.40×, limit 200)");
    expect(report).toContain("placeholder {{…}} appears 0 times"); // grouped in the reasons table
    expect(report).toContain("## Reply calls that failed (1)");
  });

  it("a full turn is extraction plus reply, per model", () => {
    const c = CASES[0]!;
    const input = replyInputFor(c, turnInputs(c)[0]!, failed);
    const r = replyRecord(base("Tamil"), input, { text: "t", log: log({ tokensOut: 812 }) }, { extractionMs: 1_500, replyMs: 900 });
    expect([r.extractionMs, r.replyMs, r.turnMs, r.tokensOut]).toEqual([1_500, 900, 2_400, 812]);
    const table = formatTurnTimes([r], ["m", "other"]);
    expect(table).toContain("| m | 1 | 1.5 s / 1.5 s | 0.9 s / 0.9 s | **2.4 s** | 2.4 s | 2.4 s |");
    expect(table).not.toContain("| other |"); // nothing measured, no row
    expect(table).toMatch(/\| m \| - \| - \| - \| 812 \| - \|/);
  });

  it("writes every reply out for reading, with the refused one shown", () => {
    const text = formatReplies(records);
    expect(text.match(/^## /gm)).toHaveLength(records.length);
    expect(text).toContain("writer's reply (refused)");
  });
});

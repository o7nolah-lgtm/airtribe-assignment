// "wait, do you remember what i do and which course i picked?" was read as
// off_topic and dodged. It's a question about themselves: answered from what
// we know. The extractor reads it as about_me; these tests cover the rest.

import { describe, expect, it } from "vitest";
import { EXTRACTION_SYSTEM_PROMPT, INTENTS } from "../llm/extraction-prompt";
import { buildBrief, REPLY_SYSTEM_PROMPT } from "../llm/reply";
import type { ProgramInfo, ReplyInput } from "../llm/templates";
import { summarize, type DecisionRecord } from "../ui/summary";
import { decide } from "./decide";
import type { ContactState, ConversationState, Decision, Intent, LeadRow, Understanding } from "./types";

const PM: ProgramInfo = { id: "p-pm", slug: "product-management", name: "Product Management", active: true, description: "x" };
const lead: LeadRow = { id: "lead-1", programId: PM.id, status: "active", name: "Kavya Iyer", email: "kavya@example.com", phone: "+919990000016", yearsExperience: 3, jobRole: "Analyst" };
const contact = (over: Partial<ContactState> = {}): ContactState => ({
  id: "c-1", phone: "+919990000016", name: "Kavya Iyer", email: null, yearsExperience: 3, jobRole: "Analyst",
  interestedProgramId: PM.id, notInterested: false, enrollments: [], leads: [], openTickets: [], pendingNudge: null, ...over,
});
const conv = (over: Partial<ConversationState> = {}): ConversationState => ({ id: "conv-1", activeFlow: "none", pendingQuestion: null, focusLeadId: null, refusals: {}, ...over });
const said = (intents: Intent[]): Understanding => ({
  ok: true, intents, details: { accepted: {}, unverified: [], rejected: [], flags: [] }, wrongFields: [], refusedFields: [], programChange: null, issues: [],
});
const run = (intents: Intent[], c = contact(), cv = conv()) => decide({ contact: c, conversation: cv, programs: [PM], understanding: said(intents) });
const types = (d: Decision) => d.actions.map((a) => a.type);

describe('"wait, do you remember what i do and which course i picked?"', () => {
  it("the extractor has an intent for it, defined in the prompt, not as off_topic", () => {
    expect(INTENTS).toContain("about_me");
    expect(EXTRACTION_SYSTEM_PROMPT).toMatch(/- about_me: asks what we know about them/);
    expect(EXTRACTION_SYSTEM_PROMPT).toMatch(/Never off_topic: we have the answer/);
  });

  it("the writer is told to answer it from <about_them> first", () => {
    expect(REPLY_SYSTEM_PROMPT).toMatch(/If they ask what we know about them, or about their own lead or tickets, answer that first, briefly, from <about_them>/);
  });

  it("isn't steered away, and doesn't count as skipping our question", () => {
    const d = run(["about_me"], contact(), conv({ activeFlow: "lead", pendingQuestion: { kind: "fields", fields: ["name", "email"], skipped: 1 } }));
    expect(types(d)).not.toContain("STEER");
    expect(types(d)).not.toContain("STOP_ASKING");
    expect(types(d)).toEqual(["ASK_MISSING"]);
    expect(d.rules).not.toContain("34");
  });

  it("after the lead is done, it gets an answer, not the closing line", () => {
    const d = run(["about_me"], contact({ leads: [lead] }), conv({ focusLeadId: lead.id }));
    expect(d.actions).toEqual([{ type: "GREET" }]);
    const input: ReplyInput = { decision: d, programs: [PM], leads: [], tickets: [], createdTicketIds: [], previousQuestion: null, about: { name: "Kavya Iyer", jobRole: "Analyst", programId: PM.id, leadIn: [PM.id] } };
    const about = buildBrief(input).aboutThem;
    expect(about).toContain("Current role: Analyst");
    expect(about).toContain("Interested in: Product Management");
  });

  it("a real off-topic message is still steered back", () => {
    const d = run(["off_topic"], contact(), conv({ activeFlow: "lead", pendingQuestion: { kind: "fields", fields: ["email"] } }));
    expect(types(d)).toEqual(["STEER"]);
  });
});

describe("the decision panel when a finished chat is closed", () => {
  const record = (d: Decision): DecisionRecord => ({
    id: "d1", intents: ["greeting"], extracted: { accepted: {}, unverified: [] }, rejected: [], actions: d.actions, rulesFired: d.rules,
    outcome: "no_change", error: null, extractionFallback: false, replyFallback: false,
  });
  const ctx = { programName: () => "Product Management", ticketId: () => null };

  it('says "Closed the chat warmly."', () => {
    const closed = run(["greeting"], contact({ leads: [lead] }), conv({ focusLeadId: lead.id }));
    expect(summarize(record(closed), ctx)).toBe("Closed the chat warmly.");
  });

  it("a hello in a new chat still says it greeted them", () => {
    expect(summarize(record(run(["greeting"])), ctx)).toBe("Greeted them and asked what they need.");
  });
});

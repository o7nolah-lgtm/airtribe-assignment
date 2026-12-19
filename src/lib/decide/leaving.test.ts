// Live, 2026-12-19: a visitor with no interest said "not interested in any
// course", "no" and "bye", and was asked for details after each one.

import { describe, expect, it } from "vitest";
import { EXTRACTION_SYSTEM_PROMPT, INTENTS } from "../llm/extraction-prompt";
import { buildBrief } from "../llm/reply";
import { templateReply, type ProgramInfo, type ReplyInput } from "../llm/templates";
import type { PendingQuestion } from "../validation/types";
import { decide } from "./decide";
import type { ContactState, ConversationState, Decision, Intent, Understanding } from "./types";

const PM: ProgramInfo = { id: "p-pm", slug: "product-management", name: "Product Management", active: true, description: "x" };
const contact = (over: Partial<ContactState> = {}): ContactState => ({
  id: "c-1", phone: "+919990000018", name: null, email: null, yearsExperience: null, jobRole: null,
  interestedProgramId: null, notInterested: false, enrollments: [], leads: [], openTickets: [], pendingNudge: null, ...over,
});
const conv = (pendingQuestion: PendingQuestion | null = null): ConversationState => ({ id: "conv-1", activeFlow: pendingQuestion ? "lead" : "none", pendingQuestion, focusLeadId: null, refusals: {} });
const said = (intents: Intent[]): Understanding => ({
  ok: true, intents, details: { accepted: {}, unverified: [], rejected: [], flags: [] }, wrongFields: [], refusedFields: [], programChange: null, issues: [],
});
const run = (intents: Intent[], c: ContactState, q: PendingQuestion | null) => decide({ contact: c, conversation: conv(q), programs: [PM], understanding: said(intents) });
const input = (d: Decision): ReplyInput => ({ decision: d, programs: [PM], leads: [], tickets: [], createdTicketIds: ["TKT-1"], previousQuestion: null });
const askedRole: PendingQuestion = { kind: "fields", fields: ["jobRole"] };

describe("leaving", () => {
  it('"no" with no program in the chat means not interested', () => {
    const d = run(["decline"], contact(), askedRole);
    expect(d.actions).toEqual([{ type: "RESPECT_NO" }]);
    expect(d.conversation).toMatchObject({ pendingQuestion: null, activeFlow: "none" });
  });

  it('"no" while joining a program still refuses only the detail (row 2b)', () => {
    const d = run(["decline"], contact({ interestedProgramId: PM.id }), askedRole);
    expect(d.actions.map((a) => a.type)).not.toContain("RESPECT_NO");
  });

  it.each([["a new visitor", contact()], ["someone halfway through joining", contact({ interestedProgramId: PM.id })]])('"bye" from %s ends the chat without a question', (_who, c) => {
    const d = run(["goodbye"], c, askedRole);
    expect(d.actions).toEqual([{ type: "GREET", done: true }]);
    expect(d.conversation.pendingQuestion).toBeNull();
    expect(buildBrief(input(d)).questionRule).toBe("none");
    expect(templateReply(input(d))).not.toMatch(/\?/);
  });

  it('"bye" to our clarifying question still files the learner\'s problem', () => {
    const d = run(["goodbye"], contact({ enrollments: [{ programId: PM.id, cohort: "Cohort 8" }] }), { kind: "clarify", issue: { category: "other", summary: "Not working", details: "not working", claimsPaid: false, programId: null } });
    expect(d.actions.map((a) => a.type)).toEqual(["CREATE_TICKET"]);
    expect(d.conversation.pendingQuestion).toBeNull();
  });

  it("the extractor can tell a bye from a hello", () => {
    expect(INTENTS).toContain("goodbye");
    expect(EXTRACTION_SYSTEM_PROMPT).toMatch(/- goodbye: ends the chat/);
  });

  it("someone who keeps going off topic isn't asked the same thing every time", () => {
    const i = input(run(["off_topic"], contact(), null));
    expect(buildBrief(i).questionRule).toBe("optional");
    expect(buildBrief(i).goals.join(" ")).toMatch(/already did that twice or more/);
  });
});

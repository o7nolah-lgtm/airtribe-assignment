// A "no" that carries something else: a problem we asked about, or a
// correction. Neither may be lost to rows 33 and 2b.

import { describe, expect, it } from "vitest";
import { decide } from "./decide";
import type { LeadField } from "../validation/types";
import type { ContactState, ConversationState, Understanding } from "./types";

const PM = { id: "p-pm", slug: "product-management", name: "Product Management", active: true };
const contact = (over: Partial<ContactState> = {}): ContactState => ({
  id: "c-1", phone: "+919990000016", name: null, email: "old@example.com", yearsExperience: 3, jobRole: "Analyst",
  interestedProgramId: PM.id, notInterested: false, enrollments: [], leads: [], openTickets: [], pendingNudge: null, ...over,
});
const conv = (over: Partial<ConversationState> = {}): ConversationState => ({ id: "conv-1", activeFlow: "none", pendingQuestion: null, focusLeadId: null, refusals: {}, ...over });
const no = (wrongFields: LeadField[] = []): Understanding => ({
  ok: true, intents: ["decline"], details: { accepted: {}, unverified: [], rejected: [], flags: [] }, wrongFields, refusedFields: [], programChange: null, issues: [],
});

describe('a plain "no"', () => {
  it("to our clarifying question still files the learner's problem (row 14)", () => {
    const d = decide({
      contact: contact({ enrollments: [{ programId: PM.id, cohort: "Cohort 8" }] }),
      conversation: conv({ activeFlow: "ticket", pendingQuestion: { kind: "clarify", issue: { category: "other", summary: "Something is broken", details: "it's broken", claimsPaid: false, programId: null } } }),
      programs: [PM], understanding: no(),
    });
    expect(d.actions).toMatchObject([{ type: "CREATE_TICKET", category: "other", summary: "Something is broken" }]);
  });

  it('"no, that email is wrong" clears the email with no question pending', () => {
    const d = decide({ contact: contact(), conversation: conv(), programs: [PM], understanding: no(["email"]) });
    expect(d.contact.clear).toEqual(["email"]);
    expect(d.actions.map((a) => a.type)).not.toContain("RESPECT_NO");
  });

  it('"no, that email is wrong" isn\'t a refusal of the name we asked for', () => {
    const d = decide({ contact: contact(), conversation: conv({ activeFlow: "lead", pendingQuestion: { kind: "fields", fields: ["name"] } }), programs: [PM], understanding: no(["email"]) });
    expect(d.contact.clear).toEqual(["email"]);
    expect(d.conversation.refusals).toEqual({});
  });

  it("with nothing else in it is still respected", () => {
    const d = decide({ contact: contact(), conversation: conv(), programs: [PM], understanding: no() });
    expect(d.actions).toEqual([{ type: "RESPECT_NO" }]);
  });
});

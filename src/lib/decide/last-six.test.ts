// Small findings from the review of 2026-12-19.

import { describe, expect, it } from "vitest";
import { templateReply, type ProgramInfo } from "../llm/templates";
import { decide } from "./decide";
import type { ContactState, ConversationState, Intent, LeadRow, TicketRow, Understanding } from "./types";

const prog = (id: string, slug: string, name: string): ProgramInfo => ({ id, slug, name, active: true, description: "x" });
const BE = prog("p-be", "backend-engineering", "Backend Engineering");
const PM = prog("p-pm", "product-management", "Product Management");
const DA = prog("p-da", "data-analytics", "Data Analytics");
const programs = [BE, PM, DA];
const contact = (over: Partial<ContactState> = {}): ContactState => ({
  id: "c-1", phone: "+919990000016", name: "Vikram Rao", email: "old@example.com", yearsExperience: 3, jobRole: "Software engineer",
  interestedProgramId: null, notInterested: false, enrollments: [{ programId: BE.id, cohort: "Cohort 5" }], leads: [], openTickets: [], pendingNudge: null, ...over,
});
const conv = (over: Partial<ConversationState> = {}): ConversationState => ({ id: "conv-1", activeFlow: "none", pendingQuestion: null, focusLeadId: null, refusals: {}, ...over });
const said = (intents: Intent[], accepted: object = {}): Understanding => ({
  ok: true, intents, details: { accepted, unverified: [], rejected: [], flags: [] }, wrongFields: [], refusedFields: [], programChange: null, issues: [],
});

describe("an enrolled engineer asks what to take next", () => {
  it("isn't asked what they do; is shown the programs they don't have", () => {
    const d = decide({ contact: contact(), conversation: conv(), programs, understanding: said(["exploring"]) });
    expect(d.actions).toEqual([{ type: "ASK_PROGRAM", options: [PM.id, DA.id] }]);
  });
  it("is asked what they do when we don't know", () => {
    const d = decide({ contact: contact({ jobRole: null }), conversation: conv(), programs, understanding: said(["exploring"]) });
    expect(d.actions).toEqual([{ type: "EXPLORE" }]);
  });
});

describe('"which ticket is this about?"', () => {
  const t = (id: string, publicId: string): TicketRow => ({ id, publicId, conversationId: "conv-1", category: "login", summary: "s" });
  it.each(["decline", "goodbye", "opt_out"] as const)("%s keeps the new details, on the newest ticket", (intent) => {
    const d = decide({
      contact: contact({ openTickets: [t("t-10", "TKT-1010"), t("t-9", "TKT-999")] }), programs, understanding: said([intent]),
      conversation: conv({ activeFlow: "ticket", pendingQuestion: { kind: "which_ticket", ticketIds: ["t-9", "t-10"], details: "now it shows error 403" } }),
    });
    expect(d.actions).toContainEqual({ type: "UPDATE_TICKET", ticketId: "t-10", details: "now it shows error 403" });
    expect(d.conversation.pendingQuestion).toBeNull();
  });
});

it("a new email on two leads is said once", () => {
  const lead = (id: string, programId: string): LeadRow => ({ id, programId, status: "active", name: "Vikram Rao", email: "old@example.com", phone: "+919990000016", yearsExperience: 3, jobRole: "Software engineer" });
  const leads = [lead("l-1", PM.id), lead("l-2", DA.id)];
  const d = decide({ contact: contact({ enrollments: [], leads }), conversation: conv(), programs, understanding: said([], { email: "new@example.com" }) });
  expect(d.actions.filter((a) => a.type === "UPDATE_LEAD")).toHaveLength(2);
  const text = templateReply({ decision: d, programs, leads: leads.map((l) => ({ ...l })), tickets: [], createdTicketIds: [], previousQuestion: null } as never);
  expect(text.match(/updated your email/g)).toHaveLength(1);
});

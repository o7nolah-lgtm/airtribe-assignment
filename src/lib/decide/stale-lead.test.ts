// A new email in a new chat reaches their lead, even when the model doesn't
// call it a correction (row 5).

import { describe, expect, it } from "vitest";
import type { ValidationResult } from "../validation/extraction";
import { decide } from "./decide";
import type { ContactState, ConversationState, LeadRow, Understanding } from "./types";

const PM = { id: "p-pm", slug: "product-management", name: "Product Management", active: true };
const lead: LeadRow = { id: "lead-1", programId: PM.id, status: "active", name: "Kavya Iyer", email: "kavya@example.com", phone: "+919990000016", yearsExperience: 3, jobRole: "Analyst" };
const contact: ContactState = {
  id: "c-1", phone: "+919990000016", name: "Kavya Iyer", email: "kavya@example.com", yearsExperience: 3, jobRole: "Analyst",
  interestedProgramId: PM.id, notInterested: false, enrollments: [], leads: [lead], openTickets: [], pendingNudge: null,
};
const newChat: ConversationState = { id: "conv-2", activeFlow: "none", pendingQuestion: null, focusLeadId: null, refusals: {} };
const gives = (accepted: ValidationResult["accepted"]): Understanding => ({
  ok: true, intents: [], details: { accepted, unverified: [], rejected: [], flags: [] }, wrongFields: [], refusedFields: [], programChange: null, issues: [],
});

describe("a detail given in a new chat", () => {
  it("updates their lead as well as the contact", () => {
    const d = decide({ contact, conversation: newChat, programs: [PM], understanding: gives({ email: "kavya.iyer@example.com" }) });
    expect(d.contact.set).toEqual({ email: "kavya.iyer@example.com" });
    expect(d.actions).toContainEqual({ type: "UPDATE_LEAD", leadId: lead.id, changes: { email: "kavya.iyer@example.com" } });
  });

  it("the same detail again changes nothing", () => {
    const d = decide({ contact, conversation: newChat, programs: [PM], understanding: gives({ email: "kavya@example.com" }) });
    expect(d.actions.map((a) => a.type)).not.toContain("UPDATE_LEAD");
  });
});

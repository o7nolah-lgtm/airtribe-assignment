// Bugs from the live run: a "no" to one detail, a bare "ok", and asking the
// same thing twice in one message.

import { describe, expect, it } from "vitest";
import { buildBrief, checkReply } from "../llm/reply";
import { templateReply, type ProgramInfo } from "../llm/templates";
import type { ValidationResult } from "../validation/extraction";
import type { LeadField, PendingQuestion } from "../validation/types";
import { decide } from "./decide";
import type { ContactState, ConversationState, Decision, Intent, Understanding } from "./types";

const PM: ProgramInfo = { id: "p-pm", slug: "product-management", name: "Product Management", active: true, description: "Product thinking." };

const contact: ContactState = {
  id: "c-1", phone: "+919990000011", name: null, email: null, yearsExperience: 3, jobRole: "Analyst",
  interestedProgramId: PM.id, notInterested: false, enrollments: [], leads: [], openTickets: [], pendingNudge: null,
};
const waitingOn = (pendingQuestion: PendingQuestion, over: Partial<ConversationState> = {}): ConversationState => ({
  id: "conv-1", activeFlow: "lead", pendingQuestion, focusLeadId: null, refusals: {}, ...over,
});
type T = { intents?: Intent[]; accepted?: ValidationResult["accepted"]; refusedFields?: LeadField[] };
const said = (t: T): Understanding => ({
  ok: true, intents: t.intents ?? [], details: { accepted: t.accepted ?? {}, unverified: [], rejected: [], flags: [] },
  wrongFields: [], refusedFields: t.refusedFields ?? [], programChange: null, issues: [],
});
const run = (u: Understanding, conv: ConversationState, c = contact) => decide({ contact: c, conversation: conv, programs: [PM], understanding: u });
const types = (d: Decision) => d.actions.map((a) => a.type);
const reply = (d: Decision) =>
  templateReply({ decision: d, programs: [PM], leads: [], tickets: [], createdTicketIds: [], previousQuestion: null });

describe('"no" to one detail', () => {
  // The extractor returns the refused field AND "decline".
  const no = said({ intents: ["decline"], refusedFields: ["email"] });
  const askedEmail: PendingQuestion = { kind: "fields", fields: ["email"] };

  it("the first no explains why once and keeps the question open", () => {
    const d = run(no, waitingOn(askedEmail));
    expect(types(d)).toEqual(["ASK_MISSING"]);
    expect(d.conversation.pendingQuestion).toEqual(askedEmail);
    expect(d.conversation.refusals).toEqual({ email: 1 });
    expect(reply(d)).toMatch(/We need your email/);
  });

  it("the second stops asking for it and keeps what we have", () => {
    const d = run(no, waitingOn(askedEmail, { refusals: { email: 1 } }), { ...contact, name: "Riya Sharma" });
    expect(types(d)).toEqual(["STOP_ASKING"]);
    expect(d.contact.clear).toEqual([]);
  });

  it("is still not RESPECT_NO when no question is pending", () => {
    const d = run(no, waitingOn(askedEmail, { pendingQuestion: null }));
    expect(types(d)).not.toContain("RESPECT_NO");
  });
});

describe('a bare "ok" is agreement', () => {
  const agreed = said({ intents: ["agreement"] });

  it("is not a skipped question, and asks for one thing", () => {
    const d = run(agreed, waitingOn({ kind: "fields", fields: ["name", "email"], skipped: 1 }));
    expect(types(d)).toEqual(["ASK_MISSING"]);
    expect(reply(d)).toBe("Great, what's your full name?");
  });

  it("is a yes to our offer of a call", () => {
    const d = run(agreed, waitingOn({ kind: "offer", programId: PM.id }));
    expect(reply(d)).toBe("Great, what's your full name?");
  });
});

describe("never the same thing twice in one message", () => {
  const ask = (more: object) =>
    ({ rules: [], actions: [{ type: "ASK_MISSING", fields: ["email"], rejected: [], explain: [], angle: false, ...more }],
      contact: { set: {}, clear: [], interestedProgramId: null, optOut: false }, nudge: null,
      conversation: { activeFlow: "lead", pendingQuestion: null, focus: { leadId: null }, refusals: {} }, echo: [] }) as Decision;

  it("says the reason once when explaining", () => {
    const text = reply(ask({ explain: ["email"] }));
    expect(text).not.toMatch(/so the team can contact you/);
  });

  it("refuses a written reply that requests the same detail twice", () => {
    const d = ask({});
    const brief = buildBrief({ decision: d, programs: [PM], leads: [], tickets: [], createdTicketIds: [], previousQuestion: null });
    const check = (t: string) => checkReply(t, brief, { userMessage: "hi", actions: d.actions });
    expect(check("Please share your email. What's your email?")).toBe("asks for the same thing twice");
    expect(check("Nice one. What's your email?")).toBeNull();
  });
});

describe("repeating a value back", () => {
  const d: Decision = {
    rules: [], actions: [{ type: "ASK_MISSING", fields: ["name"], rejected: [], explain: [], angle: false }],
    contact: { set: {}, clear: [], interestedProgramId: null, optOut: false }, nudge: null,
    conversation: { activeFlow: "lead", pendingQuestion: null, focus: { leadId: null }, refusals: {} },
    echo: [{ field: "experience", value: 4 }, { field: "email", value: "riya@example.com" }],
  };
  const brief = buildBrief({ decision: d, programs: [PM], leads: [], tickets: [], createdTicketIds: [], previousQuestion: null });
  const check = (t: string) => checkReply(t, brief, { userMessage: "char saal", actions: d.actions });

  it("gives the writer no {{echo}} and no English wording", () => {
    expect(brief.facts).not.toMatch(/\{\{echo\}\}|Got it/);
    expect(brief.slots).not.toHaveProperty("echo");
  });

  it("accepts natural wording when the number and email are right", () => {
    expect(check("Badhiya, 4 saal aur riya@example.com, note kar liya. Aapka naam?")).toBeNull();
  });

  it("refuses a wrong or missing number or email", () => {
    expect(check("5 saal aur riya@example.com. Aapka naam?")).not.toBeNull();
    expect(check("4 saal aur priya@example.com. Aapka naam?")).not.toBeNull();
    expect(check("4 saal, badhiya. Aapka naam?")).not.toBeNull();
  });
});

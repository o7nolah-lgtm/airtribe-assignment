import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide";
import type { ContactState, Intent, Understanding } from "../decide/types";
import { canNudge, nudgeText, type NudgeContact } from "./nudge";

const c: NudgeContact = { notInterested: false, interestedProgramId: "p-da", enrolledProgramIds: [], activeLeadProgramIds: [], pendingNudge: false };

describe("canNudge", () => {
  it("allows a past visitor", () => expect(canNudge(c)).toEqual({ ok: true }));
  it.each([
    [{ notInterested: true }, "opted_out"],
    [{ pendingNudge: true }, "pending"],
    [{ enrolledProgramIds: ["p-da"] }, "enrolled"],
    [{ interestedProgramId: null, enrolledProgramIds: ["p-pm"] }, "enrolled"],
    [{ activeLeadProgramIds: ["p-da"] }, "has_lead"],
  ] as [Partial<NudgeContact>, string][])("blocks %o", (over, reason) => {
    expect(canNudge({ ...c, ...over })).toEqual({ ok: false, reason });
  });
  it("allows someone enrolled in another program", () => expect(canNudge({ ...c, enrolledProgramIds: ["p-pm"] })).toEqual({ ok: true }));
});

describe("nudgeText", () => {
  it("copes with a missing name or program", () => {
    expect(nudgeText("Riya Sharma", "Data Analytics")).toBe("Hi Riya, you asked about Data Analytics earlier. Still interested? Just reply yes or no.");
    expect(nudgeText(null, null)).toBe("Hi, you were looking at our programs earlier. Still interested? Just reply yes or no.");
  });
});

describe("a yes to a nudge", () => {
  const DA = { id: "p-da", slug: "data-analytics", name: "Data Analytics", active: true };
  const contact: ContactState = {
    id: "c-1", phone: "+919990000011", name: "Riya Sharma", email: null, yearsExperience: 2, jobRole: "Analyst",
    interestedProgramId: DA.id, notInterested: false, enrollments: [], leads: [], openTickets: [], pendingNudge: { id: "n-1", conversationId: "conv-1" },
  };
  const reply = (intents: Intent[]) => {
    const understanding: Understanding = { ok: true, intents, details: { accepted: {}, unverified: [], rejected: [], flags: [] }, wrongFields: [], refusedFields: [], programChange: null, issues: [] };
    return decide({ contact, programs: [DA], understanding, conversation: { id: "conv-1", activeFlow: "none", pendingQuestion: { kind: "nudge", text: "Still interested?" }, focusLeadId: null, refusals: {} } });
  };

  it.each([["agreement"], ["lead_interest"]] as const)("(%s) continues the lead with what we have: only the email is asked", (intent) => {
    const d = reply([intent]);
    expect(d.nudge).toEqual({ id: "n-1", outcome: "interested" });
    expect(d.actions).toMatchObject([{ type: "ASK_MISSING", fields: ["email"] }]);
  });

  it("a no opts them out", () => {
    expect(reply(["decline"]).contact.optOut).toBe(true);
  });
});

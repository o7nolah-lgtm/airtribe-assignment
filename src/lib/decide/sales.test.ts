// decide(): the flow of a good salesperson, not a form (rows 28–35, and the
// new question order in row 2). Pure, like the rest of decide().

import { describe, expect, it } from "vitest";
import type { ValidationResult } from "../validation/extraction";
import type { LeadField, PendingQuestion, ProgramRef } from "../validation/types";
import { decide } from "./decide";
import { suggestProgram } from "./suggest";
import type { ContactState, ConversationState, Intent, Issue, TicketRow, Understanding } from "./types";

const PM: ProgramRef = { id: "p-pm", slug: "product-management", name: "Product Management", active: true };
const DA: ProgramRef = { id: "p-da", slug: "data-analytics", name: "Data Analytics", active: true };
const DS: ProgramRef = { id: "p-ds", slug: "data-science", name: "Data Science", active: true };
const BE: ProgramRef = { id: "p-be", slug: "backend-engineering", name: "Backend Engineering", active: true };
const FE: ProgramRef = { id: "p-fe", slug: "frontend-engineering", name: "Frontend Engineering", active: true };
const PROGRAMS = [PM, DA, DS, BE, FE];

const contact = (over: Partial<ContactState> = {}): ContactState => ({
  id: "c-1", phone: "+919990000011", name: null, email: null, yearsExperience: null, jobRole: null,
  interestedProgramId: null, notInterested: false, enrollments: [], leads: [], openTickets: [], pendingNudge: null, ...over,
});
const conversation = (over: Partial<ConversationState> = {}): ConversationState => ({
  id: "conv-1", activeFlow: "none", pendingQuestion: null, focusLeadId: null, refusals: {}, ...over,
});
const waitingOn = (q: PendingQuestion) => conversation({ activeFlow: q.kind === "offer" ? "lead" : "lead", pendingQuestion: q });

type T = { intents?: Intent[]; accepted?: ValidationResult["accepted"]; issues?: Issue[]; refusedFields?: LeadField[] };
const said = (t: T = {}): Understanding => ({
  ok: true,
  intents: t.intents ?? [],
  details: { accepted: t.accepted ?? {}, unverified: [], rejected: [], flags: [] },
  wrongFields: [],
  refusedFields: t.refusedFields ?? [],
  programChange: null,
  issues: t.issues ?? [],
});
const run = (u: Understanding, c = contact(), conv = conversation()) => decide({ contact: c, conversation: conv, programs: PROGRAMS, understanding: u });
const types = (d: ReturnType<typeof decide>) => d.actions.map((a) => a.type);
const asked = (d: ReturnType<typeof decide>) => d.actions.flatMap((a) => (a.type === "ASK_MISSING" ? a.fields : []));

describe("question order: program, then role and experience, then name and email", () => {
  it("interest with no program: asks which program first", () => {
    expect(asked(run(said({ intents: ["lead_interest"] })))).toEqual(["program"]);
  });

  it("program known: role and experience next", () => {
    const d = run(said({ intents: ["lead_interest"], accepted: { programId: PM.id } }));
    expect(asked(d)).toEqual(["jobRole", "experience"]);
    expect(d.conversation.pendingQuestion).toEqual({ kind: "fields", fields: ["jobRole", "experience"] });
  });

  it("only one of role and experience missing: asks just that one", () => {
    const d = run(said({ intents: ["lead_interest"], accepted: { programId: PM.id, jobRole: "Support Executive" } }));
    expect(asked(d)).toEqual(["experience"]);
  });

  it("name and email come last, once they've shown interest", () => {
    const d = run(said({ intents: ["lead_interest"], accepted: { programId: PM.id, jobRole: "Support Executive", yearsExperience: 3 } }));
    expect(asked(d)).toEqual(["name", "email"]);
  });
});

describe("contact details only after interest (row 32)", () => {
  const known = contact({ jobRole: "Support Executive", yearsExperience: 3, interestedProgramId: PM.id });

  it("a program question from someone we know: answers, then offers a call instead of asking for name and email", () => {
    const d = run(said({ intents: ["program_question"], accepted: { programId: PM.id } }), known);
    expect(types(d)).toEqual(["PROGRAM_INFO", "OFFER_CALL"]);
    expect(d.rules).toContain("32");
    expect(d.conversation.pendingQuestion).toEqual({ kind: "offer", programId: PM.id });
    expect(asked(d)).toEqual([]);
  });

  it("a yes to the offer: now it asks for name and email", () => {
    const d = run(said({ intents: ["lead_interest"] }), known, waitingOn({ kind: "offer", programId: PM.id }));
    expect(asked(d)).toEqual(["name", "email"]);
  });

  it("an offer they skip isn't made again straight away", () => {
    const d = run(said(), known, waitingOn({ kind: "offer", programId: PM.id }));
    expect(types(d)).not.toContain("OFFER_CALL");
    expect(d.rules).toContain("34");
    expect(d.conversation.pendingQuestion).toBeNull();
  });

  it("giving their name or email is interest: asks for the rest", () => {
    const d = run(said({ accepted: { name: "Arjun" } }), known, waitingOn({ kind: "offer", programId: PM.id }));
    expect(asked(d)).toEqual(["email"]);
  });

  it("a program question from a stranger: answers, then asks about role (not contact details)", () => {
    const d = run(said({ intents: ["program_question"], accepted: { programId: PM.id } }));
    expect(types(d)).toEqual(["PROGRAM_INFO", "ASK_MISSING"]);
    expect(asked(d)).toEqual(["jobRole", "experience"]);
  });

  it("we already asked for name and email: carrying on doesn't need a new yes", () => {
    const d = run(said({ accepted: { name: "Riya Sharma" } }), known, waitingOn({ kind: "fields", fields: ["name", "email"] }));
    expect(asked(d)).toEqual(["email"]);
  });
});

describe("unsure visitors (rows 30, 31)", () => {
  it("unsure, role unknown: asks about their work", () => {
    const d = run(said({ intents: ["exploring"] }));
    expect(types(d)).toEqual(["EXPLORE"]);
    expect(d.rules).toEqual(["30"]);
    expect(d.conversation.pendingQuestion).toEqual({ kind: "fields", fields: ["jobRole"] });
  });

  it("unsure, role known: suggests one program and asks if it sounds right", () => {
    const d = run(said({ intents: ["exploring"], accepted: { jobRole: "Customer Support Executive" } }));
    expect(d.actions).toEqual([{ type: "SUGGEST_PROGRAM", programId: PM.id }]);
    expect(d.conversation.pendingQuestion).toEqual({ kind: "confirm", field: "program", value: "Product Management" });
  });

  it("unsure, role known but nothing fits: asks which program, not about their work again", () => {
    const d = run(said({ intents: ["exploring"], accepted: { jobRole: "Chef" } }));
    expect(types(d)).toEqual(["ASK_PROGRAM"]);
  });

  it("never suggests a program they're already enrolled in", () => {
    const enrolled = contact({ jobRole: "Software Engineer", enrollments: [{ programId: BE.id, cohort: "Cohort 5" }] });
    const d = run(said({ intents: ["exploring"] }), enrolled);
    expect(d.actions).not.toContainEqual({ type: "SUGGEST_PROGRAM", programId: BE.id });
    expect(suggestProgram("Software Engineer", PROGRAMS, [BE.id])).toBeNull();
  });

  it("answering our question about their work while unsure: suggests one", () => {
    const d = run(said({ accepted: { jobRole: "Software Developer" } }), contact(), waitingOn({ kind: "fields", fields: ["jobRole"] }));
    expect(d.actions).toEqual([{ type: "SUGGEST_PROGRAM", programId: BE.id }]);
  });

  const suggested = waitingOn({ kind: "confirm", field: "program", value: "Product Management" });
  const supportRole = contact({ jobRole: "Customer Support Executive" });

  it("engaging with our suggestion ('sure, tell me') means that program, even if the model didn't say so", () => {
    const d = run(said({ intents: ["lead_interest", "program_question"] }), supportRole, suggested);
    expect(d.actions[0]).toEqual({ type: "PROGRAM_INFO", programId: PM.id });
    expect(d.contact.interestedProgramId).toBe(PM.id);
  });

  it("'what would I learn?' after a suggestion is about the suggested program", () => {
    const d = run(said({ intents: ["program_question"] }), supportRole, suggested);
    expect(types(d)[0]).toBe("PROGRAM_INFO");
  });

  it("'hmm maybe' to a suggestion: suggests once more, then lets it go", () => {
    const once = run(said(), supportRole, suggested);
    expect(types(once)).toEqual(["SUGGEST_PROGRAM"]);
    expect(once.conversation.pendingQuestion).toMatchObject({ kind: "confirm", skipped: 1 });
    const twice = run(said(), supportRole, waitingOn({ kind: "confirm", field: "program", value: "Product Management", skipped: 1 }));
    expect(types(twice)).not.toContain("SUGGEST_PROGRAM");
    expect(twice.conversation.pendingQuestion).toBeNull();
  });

  it("'is it worth it?' about a program we're discussing is a program question", () => {
    const d = run(said({ intents: ["exploring"] }), contact({ interestedProgramId: PM.id }), conversation({ activeFlow: "lead" }));
    expect(types(d)[0]).toBe("PROGRAM_INFO");
  });
});

describe("gentle, not pushy", () => {
  const waiting: PendingQuestion = { kind: "fields", fields: ["jobRole", "experience"] };
  const pm = contact({ interestedProgramId: PM.id });

  it("off-topic once while we wait: steers back without repeating the question", () => {
    const d = run(said({ intents: ["off_topic"] }), pm, waitingOn(waiting));
    expect(d.actions).toEqual([{ type: "STEER", reask: false }]);
    expect(d.conversation.pendingQuestion).toEqual({ ...waiting, skipped: 1 });
    expect(d.conversation.activeFlow).toBe("lead");
  });

  it("off-topic twice in a row: now asks again", () => {
    const d = run(said({ intents: ["off_topic"] }), pm, waitingOn({ ...waiting, skipped: 1 }));
    expect(d.actions).toEqual([{ type: "STEER", reask: true }]);
    expect(d.conversation.pendingQuestion).toEqual({ ...waiting, skipped: 2 });
  });

  // A question of their own isn't skipping ours (Aman's chat: "how does it
  // run? I have a full-time job" was counted as a skip).
  it("a question of their own while we wait: answers, then asks plainly, no skip counted", () => {
    const d = run(said({ intents: ["program_question"], accepted: { programId: PM.id } }), pm, waitingOn(waiting));
    const ask = d.actions.find((a) => a.type === "ASK_MISSING");
    expect(ask).toMatchObject({ fields: ["jobRole", "experience"], angle: false });
    expect(d.rules).not.toContain("34");
    expect(d.conversation.pendingQuestion).toEqual(waiting);
  });

  it("skipped twice: stops asking, lightly, and leaves the flow", () => {
    const d = run(said({ intents: ["greeting"] }), contact(), waitingOn({ kind: "fields", fields: ["program"], skipped: 1 }));
    expect(asked(d)).toEqual([]);
    expect(d.actions).toEqual([{ type: "STOP_ASKING", fields: ["program"] }]);
    expect(d.rules).toContain("34");
    expect(d.conversation.pendingQuestion).toBeNull();
    expect(d.conversation.activeFlow).toBe("none");
  });

  it("'ok' or 'thanks' with nothing going on: reply in kind, not a steer", () => {
    expect(types(run(said()))).toEqual(["GREET"]);
  });

  it("'ok' to our offer, read as confirming what we already have: no re-asking, on to name and email", () => {
    const rejected = [
      { field: "program" as const, value: "Product Management", reason: "bad_confirmation" as const },
      { field: "jobRole" as const, value: "Support", reason: "bad_confirmation" as const },
    ];
    const u = said({ intents: ["lead_interest"] });
    if (u.ok) u.details.rejected = rejected;
    const d = run(u, contact({ jobRole: "Support", yearsExperience: 4, interestedProgramId: PM.id }), waitingOn({ kind: "offer", programId: PM.id }));
    expect(types(d)).toEqual(["ASK_MISSING"]);
    expect(asked(d)).toEqual(["name", "email"]);
  });

  it("a fresh question isn't 'another way'", () => {
    const d = run(said({ intents: ["lead_interest"], accepted: { programId: PM.id } }));
    expect(d.actions.find((a) => a.type === "ASK_MISSING")).toMatchObject({ angle: false });
  });

  it("a plain no outside a nudge: respects it and stops asking (row 33)", () => {
    const d = run(said({ intents: ["decline"] }), pm, waitingOn({ kind: "offer", programId: PM.id }));
    expect(types(d)).toEqual(["RESPECT_NO"]);
    expect(d.conversation.pendingQuestion).toBeNull();
    expect(d.conversation.activeFlow).toBe("none");
    expect(d.contact.optOut).toBe(false); // not "don't contact me"
  });
});

describe("learners with a problem: care first, no selling (row 35)", () => {
  const learner = contact({ enrollments: [{ programId: DA.id, cohort: "Cohort 12" }], jobRole: "Analyst", yearsExperience: 2 });
  const login: Issue = { category: "login", summary: "Can't log in", details: "OTP never arrives", vague: false, claimsPaid: false, programId: null, match: { kind: "new" } };
  const t: TicketRow = { id: "t-1", publicId: "TKT-1001", conversationId: "conv-1", category: "login", summary: "Can't log in" };

  it("an issue and a program question: files the ticket, answers, asks nothing for a lead", () => {
    const d = run(said({ intents: ["support_issue", "program_question"], issues: [login], accepted: { programId: PM.id } }), learner);
    expect(types(d)).toEqual(["CREATE_TICKET", "PROGRAM_INFO"]);
    expect(d.rules).toContain("35");
  });

  it("a program question later in a support chat: answers, no lead questions", () => {
    const d = run(said({ intents: ["program_question"], accepted: { programId: PM.id } }), { ...learner, openTickets: [t] });
    expect(types(d)).toEqual(["PROGRAM_INFO"]);
  });

  it("…unless they clearly ask to join", () => {
    const d = run(said({ intents: ["lead_interest"], accepted: { programId: PM.id } }), { ...learner, openTickets: [t] });
    expect(types(d)).toEqual(["ASK_MISSING"]);
  });
});

describe("greetings and emergencies (rows 28, 29)", () => {
  it("a hello on its own is a greeting, not a steer", () => {
    const d = run(said({ intents: ["greeting"] }));
    expect(d.actions).toEqual([{ type: "GREET" }]);
    expect(d.rules).toEqual(["28"]);
  });

  it("an emergency: care, no steer, no lead question, and the flow is kept for later", () => {
    const waiting: PendingQuestion = { kind: "fields", fields: ["jobRole", "experience"] };
    const d = run(said({ intents: ["emergency", "off_topic"] }), contact({ interestedProgramId: PM.id }), waitingOn(waiting));
    expect(types(d)).toEqual(["EMERGENCY"]);
    expect(d.conversation.pendingQuestion).toEqual({ ...waiting, skipped: 1 });
  });
});

describe("suggestProgram: one program from their role (pure)", () => {
  it.each([
    ["Customer Support Executive", PM.id],
    ["Business Analyst at a bank", PM.id],
    ["Marketing Manager", PM.id],
    ["Data Analyst", DA.id],
    ["Accountant", DA.id],
    ["Software Developer", BE.id],
    ["QA Engineer", BE.id],
    ["Frontend Developer", FE.id],
    ["Machine Learning intern", DS.id],
    ["Chef", null],
    ["Final-year student", null],
  ])("%s → %s", (role, id) => {
    expect(suggestProgram(role, PROGRAMS)).toBe(id);
  });

  it("never suggests an inactive program", () => {
    expect(suggestProgram("Product Owner", [{ ...PM, active: false }, DA])).toBeNull();
  });
});

// Bugs from Aman Gupta's and Arjun's chats (2026-12-17, 23:39 UTC).
describe("'ok' and 'no' while we wait on details", () => {
  const contactAsk: PendingQuestion = { kind: "fields", fields: ["name", "email"] };
  const ready = contact({ interestedProgramId: PM.id, jobRole: "Support", yearsExperience: 4 });

  it("'ok' (nothing else) after we ask for details is a yes: ask plainly, not another way", () => {
    const d = run(said(), ready, waitingOn(contactAsk));
    expect(types(d)).toEqual(["ASK_MISSING"]);
    expect(d.actions[0]).toMatchObject({ fields: ["name", "email"], angle: false });
    expect(d.rules).not.toContain("34");
    expect(d.conversation.pendingQuestion).toEqual(contactAsk);
  });

  it("'ok sounds good' (lead interest) after a skip is still a yes: never stops asking", () => {
    const d = run(said({ intents: ["lead_interest"] }), ready, waitingOn({ ...contactAsk, skipped: 1 }));
    expect(types(d)).toEqual(["ASK_MISSING"]);
    expect(d.actions[0]).toMatchObject({ angle: false });
    expect(d.rules).not.toContain("34");
  });

  it("a question of their own after a skip: answered, and we keep asking", () => {
    const d = run(said({ intents: ["program_question"] }), ready, waitingOn({ ...contactAsk, skipped: 1 }));
    expect(types(d)).toEqual(["PROGRAM_INFO", "ASK_MISSING"]);
    expect(d.rules).not.toContain("34");
  });

  it("'no' to one detail isn't 'no' to the program: says once why we need it", () => {
    const d = run(said({ intents: ["decline"] }), contact({ ...ready, name: "Arjun" }), waitingOn({ kind: "fields", fields: ["email"] }));
    expect(types(d)).not.toContain("RESPECT_NO");
    expect(d.actions).toContainEqual(expect.objectContaining({ type: "ASK_MISSING", fields: ["email"], explain: ["email"] }));
    expect(d.rules).toContain("2a");
    expect(d.conversation.refusals).toEqual({ email: 1 });
    expect(d.conversation.activeFlow).toBe("lead");
  });

  it("'no' again: respects it, stops asking for that detail, keeps the rest", () => {
    const d = run(
      said({ intents: ["decline"] }),
      contact({ ...ready, name: "Arjun" }),
      conversation({ activeFlow: "lead", pendingQuestion: { kind: "fields", fields: ["email"] }, refusals: { email: 1 } }),
    );
    expect(types(d)).toEqual(["STOP_ASKING"]);
    expect(d.actions[0]).toMatchObject({ fields: ["email"] });
    expect(d.contact.optOut).toBe(false);
  });

  it("'no' to two details at once refuses both", () => {
    const d = run(said({ intents: ["decline"] }), ready, waitingOn(contactAsk));
    expect(d.conversation.refusals).toEqual({ name: 1, email: 1 });
    expect(types(d)).not.toContain("RESPECT_NO");
  });

  it("'no' to our offer of a call is still a plain no (row 33)", () => {
    const d = run(said({ intents: ["decline"] }), ready, waitingOn({ kind: "offer", programId: PM.id }));
    expect(types(d)).toEqual(["RESPECT_NO"]);
  });
});

import { describe, expect, it } from "vitest";
import type { ValidationResult } from "../validation/extraction";
import type { LeadField, PendingQuestion, ProgramRef } from "../validation/types";
import { decide } from "./decide";
import type {
  ContactState,
  ConversationState,
  DecideInput,
  Intent,
  Issue,
  LeadRow,
  TicketRow,
  Understanding,
} from "./types";

// ─── Fixtures: fake people and programs ───────────────────────────────────────

const PM: ProgramRef = { id: "p-pm", slug: "product-management", name: "Product Management", active: true };
const DA: ProgramRef = { id: "p-da", slug: "data-analytics", name: "Data Analytics", active: true };
const DS: ProgramRef = { id: "p-ds", slug: "data-science", name: "Data Science", active: true };
const OLD: ProgramRef = { id: "p-old", slug: "old-program", name: "Old Program", active: false };
const PROGRAMS = [PM, DA, DS, OLD];

const RIYA = {
  name: "Riya Sharma",
  email: "riya@example.com",
  yearsExperience: 3,
  jobRole: "Analyst at Acme",
};

function contact(over: Partial<ContactState> = {}): ContactState {
  return {
    id: "c-1",
    phone: "+919990000011",
    name: null,
    email: null,
    yearsExperience: null,
    jobRole: null,
    interestedProgramId: null,
    notInterested: false,
    enrollments: [],
    leads: [],
    openTickets: [],
    pendingNudge: null,
    ...over,
  };
}

// Riya with every person detail filled in.
const riya = (over: Partial<ContactState> = {}) => contact({ ...RIYA, ...over });

function conversation(over: Partial<ConversationState> = {}): ConversationState {
  return { id: "conv-1", activeFlow: "none", pendingQuestion: null, focusLeadId: null, refusals: {}, ...over };
}

function lead(over: Partial<LeadRow> = {}): LeadRow {
  return { id: "lead-pm", programId: PM.id, status: "active", phone: "+919990000011", ...RIYA, ...over };
}

function ticket(over: Partial<TicketRow> = {}): TicketRow {
  return { id: "t-1", publicId: "TKT-1001", conversationId: "conv-1", category: "login", summary: "Can't log in", ...over };
}

function issue(over: Partial<Issue> = {}): Issue {
  return {
    category: "login",
    summary: "Can't log in",
    details: "OTP never arrives",
    vague: false,
    claimsPaid: false,
    programId: null,
    match: { kind: "new" },
    ...over,
  };
}

type Turn = {
  intents?: Intent[];
  accepted?: ValidationResult["accepted"];
  unverified?: ValidationResult["unverified"];
  rejected?: ValidationResult["rejected"];
  wrongFields?: LeadField[];
  refusedFields?: LeadField[];
  programChange?: "correction" | "additional" | null;
  issues?: Issue[];
};

function said(t: Turn = {}): Understanding {
  return {
    ok: true,
    intents: t.intents ?? [],
    details: { accepted: t.accepted ?? {}, unverified: t.unverified ?? [], rejected: t.rejected ?? [], flags: [] },
    wrongFields: t.wrongFields ?? [],
    refusedFields: t.refusedFields ?? [],
    programChange: t.programChange ?? null,
    issues: t.issues ?? [],
  };
}

function run(
  understanding: Understanding,
  c: ContactState = contact(),
  conv: ConversationState = conversation(),
  programs: ProgramRef[] = PROGRAMS,
) {
  const input: DecideInput = { contact: c, conversation: conv, programs, understanding };
  return decide(input);
}

const types = (d: ReturnType<typeof decide>) => d.actions.map((a) => a.type);
const action = <T extends string>(d: ReturnType<typeof decide>, type: T) => {
  const a = d.actions.find((x) => x.type === type);
  if (!a) throw new Error(`no ${type} in ${JSON.stringify(types(d))}`);
  return a as Extract<ReturnType<typeof decide>["actions"][number], { type: T }>;
};

const askingFor = (fields: LeadField[]): PendingQuestion => ({ kind: "fields", fields });
const inLeadFlow = (fields: LeadField[], over: Partial<ConversationState> = {}) =>
  conversation({ activeFlow: "lead", pendingQuestion: askingFor(fields), ...over });

// ─── One test per row of PLAN.md §2 ───────────────────────────────────────────

describe("row 1: extraction failed", () => {
  it("repeats the last question and changes nothing", () => {
    const conv = inLeadFlow(["email"], { focusLeadId: null });
    const d = run({ ok: false, error: "timeout" }, riya({ email: null }), conv);
    expect(d.rules).toEqual(["1"]);
    expect(types(d)).toEqual(["FALLBACK_STAY"]);
    expect(d.contact).toEqual({ set: {}, clear: [], interestedProgramId: null, optOut: false });
    expect(d.nudge).toBeNull();
    expect(d.echo).toEqual([]);
  });
});

describe("row 2: lead intent, fields missing", () => {
  it("asks in groups, in order: program → role and experience → name and email", () => {
    const d = run(said({ intents: ["lead_interest"] }));
    expect(d.rules).toContain("2");
    expect(action(d, "ASK_MISSING").fields).toEqual(["program"]);
    expect(d.conversation.activeFlow).toBe("lead");
    expect(d.conversation.pendingQuestion).toEqual(askingFor(["program"]));
  });

  it("never asks again for a detail it already has", () => {
    const d = run(said({ intents: ["lead_interest"], accepted: { programId: DA.id } }), contact({ name: "Riya Sharma" }));
    expect(action(d, "ASK_MISSING").fields).toEqual(["jobRole", "experience"]);
  });

  it("saves the valid details from this turn on the contact", () => {
    const d = run(said({ intents: ["lead_interest"], accepted: { name: "Riya Sharma", programId: DA.id } }));
    expect(d.contact.set).toEqual({ name: "Riya Sharma" });
    expect(d.contact.interestedProgramId).toBe(DA.id);
  });

  it("asks first for a detail that was just rejected, and passes the reason on", () => {
    const rejected = [{ field: "jobRole" as const, value: "ok", reason: "filler" as const }];
    const d = run(said({ accepted: { email: "riya@example.com" }, rejected }), contact({ name: "Riya Sharma" }), inLeadFlow(["email", "jobRole"], { pendingQuestion: askingFor(["email"]) }));
    const ask = action(d, "ASK_MISSING");
    expect(ask.fields[0]).toBe("jobRole");
    expect(ask.rejected).toEqual(rejected);
  });

  it("keeps going with details alone while in the lead flow", () => {
    const d = run(said({ accepted: { name: "Riya Sharma" } }), contact(), inLeadFlow(["name"]));
    expect(action(d, "ASK_MISSING").fields).toEqual(["program"]);
  });
});

describe("row 3: program unclear or not in the list", () => {
  it("offers the candidates when the program is ambiguous", () => {
    const rejected = [{ field: "program" as const, value: "data", reason: "ambiguous_program" as const, candidates: [DA.slug, DS.slug] }];
    const d = run(said({ intents: ["lead_interest"], rejected }), riya());
    expect(d.rules).toContain("3");
    expect(action(d, "ASK_PROGRAM").options).toEqual([DA.id, DS.id]);
    expect(d.conversation.pendingQuestion).toEqual(askingFor(["program"]));
  });

  it("offers every active program when it's not in the list", () => {
    const rejected = [{ field: "program" as const, value: "MBA", reason: "unknown_program" as const }];
    const d = run(said({ intents: ["lead_interest"], rejected }), riya());
    expect(action(d, "ASK_PROGRAM").options).toEqual([PM.id, DA.id, DS.id]);
  });

  it("offers every active program for 'what courses do you have?'", () => {
    const d = run(said({ intents: ["program_question"] }));
    expect(action(d, "ASK_PROGRAM").options).toEqual([PM.id, DA.id, DS.id]);
  });
});

describe("row 3a: unverified values are saved and echoed", () => {
  it("echoes unverified values with the next question, not the verified ones", () => {
    const d = run(
      said({
        intents: ["lead_interest"],
        accepted: { name: "Riya Sharma", email: "riya@example.com" },
        unverified: [{ field: "email", value: "riya@example.com", quote: "riya at example dot com" }],
      }),
    );
    expect(d.rules).toContain("3a");
    expect(d.contact.set).toEqual({ name: "Riya Sharma", email: "riya@example.com" });
    expect(d.echo).toEqual([{ field: "email", value: "riya@example.com" }]);
    expect(types(d)).toContain("ASK_MISSING");
  });

  it("echoes nothing when every value is verified", () => {
    const d = run(said({ intents: ["lead_interest"], accepted: { name: "Riya Sharma" } }));
    expect(d.echo).toEqual([]);
    expect(d.rules).not.toContain("3a");
  });
});

describe("row 3b: an echoed value is wrong and the user gives the right one", () => {
  it("replaces it on the contact and on the lead", () => {
    const d = run(
      said({ wrongFields: ["email"], accepted: { email: "riya.s@example.com" } }),
      riya({ leads: [lead()] }),
      conversation({ focusLeadId: "lead-pm" }),
    );
    expect(d.rules).toContain("3b");
    expect(d.contact.set).toEqual({ email: "riya.s@example.com" });
    expect(d.contact.clear).toEqual([]);
    expect(action(d, "UPDATE_LEAD")).toEqual({ type: "UPDATE_LEAD", leadId: "lead-pm", changes: { email: "riya.s@example.com" } });
  });
});

describe("row 3c: an echoed value is wrong, no new value given", () => {
  it("clears the field and asks for it again", () => {
    const d = run(said({ wrongFields: ["email"] }), riya(), inLeadFlow(["experience"]));
    expect(d.rules).toContain("3c");
    expect(d.contact.clear).toEqual(["email"]);
    expect(action(d, "ASK_MISSING").fields[0]).toBe("email");
  });
});

describe("row 4: all six valid, no lead yet", () => {
  it("creates the lead with the phone from the contact, then leaves the lead flow", () => {
    const d = run(said({ accepted: { jobRole: "Analyst at Acme" } }), riya({ jobRole: null, interestedProgramId: PM.id }), inLeadFlow(["jobRole"]));
    expect(d.rules).toContain("4");
    expect(action(d, "CREATE_LEAD")).toEqual({
      type: "CREATE_LEAD",
      lead: { programId: PM.id, phone: "+919990000011", ...RIYA },
      reactivateLeadId: null,
    });
    expect(d.conversation).toEqual({ activeFlow: "none", pendingQuestion: null, focus: { newLead: true }, refusals: {} });
  });

  it("brings back a withdrawn lead for the same program instead of inserting", () => {
    const d = run(said({ intents: ["lead_interest"], accepted: { programId: PM.id } }), riya({ leads: [lead({ id: "lead-old", status: "withdrawn" })] }));
    expect(action(d, "CREATE_LEAD").reactivateLeadId).toBe("lead-old");
    expect(d.conversation.focus).toEqual({ leadId: "lead-old" });
  });
});

describe("row 5: lead exists, user corrects a field", () => {
  it("updates the focus lead with what changed", () => {
    const d = run(
      said({ accepted: { jobRole: "Senior Analyst at Acme" } }),
      riya({ leads: [lead()] }),
      conversation({ focusLeadId: "lead-pm" }),
    );
    expect(d.rules).toContain("5");
    expect(action(d, "UPDATE_LEAD")).toEqual({ type: "UPDATE_LEAD", leadId: "lead-pm", changes: { jobRole: "Senior Analyst at Acme" } });
  });

  it("updates only the lead being discussed when there are two", () => {
    const leads = [lead(), lead({ id: "lead-da", programId: DA.id })];
    const d = run(said({ accepted: { email: "new@example.com" } }), riya({ leads }), conversation({ focusLeadId: "lead-da" }));
    expect(d.actions.filter((a) => a.type === "UPDATE_LEAD")).toEqual([
      { type: "UPDATE_LEAD", leadId: "lead-da", changes: { email: "new@example.com" } },
    ]);
  });
});

describe("row 6: lead exists, nothing new", () => {
  it("says they're already on the list", () => {
    const d = run(said({ intents: ["lead_interest"], accepted: { programId: PM.id } }), riya({ leads: [lead()] }));
    expect(d.rules).toContain("6");
    expect(types(d)).toEqual(["ALREADY_LEAD"]);
    expect(d.conversation.focus).toEqual({ leadId: "lead-pm" });
  });
});

describe("row 7: asks about a program they're enrolled in", () => {
  it("says so and creates no lead, even with all six details", () => {
    const d = run(
      said({ intents: ["lead_interest"], accepted: { programId: PM.id } }),
      riya({ enrollments: [{ programId: PM.id, cohort: "Cohort 8" }] }),
    );
    expect(d.rules).toContain("7");
    expect(types(d)).toEqual(["ALREADY_ENROLLED"]);
  });
});

describe("row 8: enrolled learner, different program", () => {
  it("creates the lead straight away, reusing their details", () => {
    const d = run(
      said({ intents: ["lead_interest"], accepted: { programId: PM.id } }),
      riya({ enrollments: [{ programId: DA.id, cohort: "Cohort 12" }] }),
    );
    expect(d.rules).toContain("8");
    expect(action(d, "CREATE_LEAD").lead).toEqual({ programId: PM.id, phone: "+919990000011", ...RIYA });
  });

  it("asks only for what's missing", () => {
    const d = run(
      said({ intents: ["lead_interest"], accepted: { programId: PM.id } }),
      riya({ jobRole: null, enrollments: [{ programId: DA.id, cohort: "Cohort 12" }] }),
    );
    expect(action(d, "ASK_MISSING").fields).toEqual(["jobRole"]);
  });
});

describe("row 9: tell me about X", () => {
  it("answers from the program description, saves the interest and continues the lead flow", () => {
    const d = run(said({ intents: ["program_question"], accepted: { programId: DA.id } }));
    expect(d.rules).toContain("9");
    expect(types(d)).toEqual(["PROGRAM_INFO", "ASK_MISSING"]);
    expect(action(d, "PROGRAM_INFO").programId).toBe(DA.id);
    expect(d.contact.interestedProgramId).toBe(DA.id);
    expect(d.conversation.activeFlow).toBe("lead");
  });

  // "hi I'm Riya, tell me about the PM course", read only as program_question
  // (Luna did this in the eval): no lead_interest, still a lead.
  it("with no lead_interest: saves the details, answers, and asks for the next ones (never the name)", () => {
    const d = run(said({ intents: ["greeting", "program_question"], accepted: { name: "Riya Sharma", programId: PM.id } }));
    expect(d.rules).toContain("9");
    expect(types(d)).toEqual(["PROGRAM_INFO", "ASK_MISSING"]);
    expect(action(d, "PROGRAM_INFO").programId).toBe(PM.id);
    expect(d.contact.set).toEqual({ name: "Riya Sharma" });
    expect(d.contact.interestedProgramId).toBe(PM.id);
    const asked = action(d, "ASK_MISSING").fields;
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.length).toBeLessThanOrEqual(2);
    expect(asked).not.toContain("name");
    expect(asked).not.toContain("program");
    expect(d.conversation.activeFlow).toBe("lead");
  });
});

describe("row 10: correction to a program with no lead", () => {
  it("moves the focus lead to the new program", () => {
    const d = run(
      said({ programChange: "correction", accepted: { programId: DA.id } }),
      riya({ leads: [lead()] }),
      conversation({ focusLeadId: "lead-pm" }),
    );
    expect(d.rules).toContain("10");
    expect(types(d)).toEqual(["MOVE_LEAD"]);
    expect(action(d, "MOVE_LEAD")).toEqual({ type: "MOVE_LEAD", leadId: "lead-pm", toProgramId: DA.id, reactivateLeadId: null, changes: {} });
    expect(d.conversation.focus).toEqual({ leadId: "lead-pm" });
  });

  it("where the lead for the new program is withdrawn: moves into that row (withdrawn leads don't count as existing)", () => {
    const d = run(
      said({ programChange: "correction", accepted: { programId: DA.id } }),
      riya({ leads: [lead(), lead({ id: "lead-da", programId: DA.id, status: "withdrawn" })] }),
      conversation({ focusLeadId: "lead-pm" }),
    );
    expect(d.rules).toContain("10");
    expect(action(d, "MOVE_LEAD")).toMatchObject({ leadId: "lead-pm", toProgramId: DA.id, reactivateLeadId: "lead-da" });
    expect(d.conversation.focus).toEqual({ leadId: "lead-da" });
  });
});

describe("row 11: correction to a program where the lead exists", () => {
  it("withdraws the focus lead and merges into the existing one", () => {
    const d = run(
      said({ programChange: "correction", accepted: { programId: DA.id } }),
      riya({ email: "riya.new@example.com", leads: [lead(), lead({ id: "lead-da", programId: DA.id })] }),
      conversation({ focusLeadId: "lead-pm" }),
    );
    expect(d.rules).toContain("11");
    expect(types(d)).toEqual(["MERGE_INTO_EXISTING"]);
    expect(action(d, "MERGE_INTO_EXISTING")).toEqual({
      type: "MERGE_INTO_EXISTING",
      fromLeadId: "lead-pm",
      intoLeadId: "lead-da",
      changes: { email: "riya.new@example.com" }, // newer details carried over
    });
    expect(d.conversation.focus).toEqual({ leadId: "lead-da" });
  });
});

describe("row 12: also interested in another program", () => {
  it("creates a second lead and leaves the first alone", () => {
    const d = run(
      said({ programChange: "additional", accepted: { programId: DA.id } }),
      riya({ leads: [lead()] }),
      conversation({ focusLeadId: "lead-pm" }),
    );
    expect(d.rules).toContain("12");
    expect(types(d)).toEqual(["CREATE_LEAD"]);
    expect(action(d, "CREATE_LEAD").lead.programId).toBe(DA.id);
  });
});

describe("row 13: vague issue, not yet clarified", () => {
  it("asks one clarifying question and remembers the issue", () => {
    const vague = issue({ category: "other", summary: "Something's broken", details: "it's not working", vague: true });
    const d = run(said({ intents: ["support_issue"], issues: [vague] }), contact({ enrollments: [{ programId: DA.id, cohort: "Cohort 12" }] }));
    expect(d.rules).toContain("13");
    expect(types(d)).toEqual(["ASK_CLARIFY"]);
    expect(d.conversation.activeFlow).toBe("ticket");
    expect(d.conversation.pendingQuestion).toEqual({
      kind: "clarify",
      issue: { category: "other", summary: "Something's broken", details: "it's not working", claimsPaid: false, programId: null },
    });
  });
});

describe("row 14: specific issue, or vague after one clarification", () => {
  const enrolled = contact({ ...RIYA, enrollments: [{ programId: DA.id, cohort: "Cohort 12" }] });

  it("creates a verified ticket with the program and cohort from the enrollment", () => {
    const d = run(said({ intents: ["support_issue"], issues: [issue()] }), enrolled);
    expect(d.rules).toContain("14");
    expect(action(d, "CREATE_TICKET")).toEqual({
      type: "CREATE_TICKET",
      issueIndex: 0,
      category: "login",
      summary: "Can't log in",
      details: "OTP never arrives",
      verified: true,
      claimsPaid: false,
      programId: DA.id,
      cohort: "Cohort 12",
    });
    expect(d.conversation).toEqual({ activeFlow: "none", pendingQuestion: null, focus: { leadId: null }, refusals: {} });
  });

  it("picks the enrollment the user names when there are two", () => {
    const two = contact({ enrollments: [{ programId: DA.id, cohort: "Cohort 12" }, { programId: DS.id, cohort: "Cohort 3" }] });
    const named = run(said({ issues: [issue({ programId: DS.id })] }), two);
    expect(action(named, "CREATE_TICKET")).toMatchObject({ programId: DS.id, cohort: "Cohort 3" });
    const unnamed = run(said({ issues: [issue()] }), two);
    expect(action(unnamed, "CREATE_TICKET")).toMatchObject({ programId: null, cohort: null });
  });

  const pending: PendingQuestion = {
    kind: "clarify",
    issue: { category: "other", summary: "Something's broken", details: "it's not working", claimsPaid: false, programId: null },
  };

  it("after the clarifying question, a still-vague answer files an Other ticket with both messages", () => {
    const vague = issue({ category: "other", details: "just doesn't work", vague: true });
    const d = run(said({ issues: [vague] }), enrolled, conversation({ activeFlow: "ticket", pendingQuestion: pending }));
    expect(action(d, "CREATE_TICKET")).toMatchObject({ category: "other", details: "it's not working\njust doesn't work" });
    expect(d.conversation.pendingQuestion).toBeNull();
  });

  it("after the clarifying question, a specific answer files it under the real category", () => {
    const answer = issue({ category: "recording", summary: "Recordings missing", details: "week 3 recordings won't load" });
    const d = run(said({ issues: [answer] }), enrolled, conversation({ activeFlow: "ticket", pendingQuestion: pending }));
    expect(action(d, "CREATE_TICKET")).toMatchObject({
      category: "recording",
      summary: "Recordings missing",
      details: "it's not working\nweek 3 recordings won't load",
    });
  });

  it("files it even when the answer isn't an issue at all (one question only)", () => {
    const d = run(said({ intents: ["greeting"] }), enrolled, conversation({ activeFlow: "ticket", pendingQuestion: pending }));
    expect(action(d, "CREATE_TICKET")).toMatchObject({ category: "other", details: "it's not working" });
  });
});

describe("row 15: the LLM says it's an open ticket in this conversation", () => {
  it("updates that ticket", () => {
    const d = run(
      said({ issues: [issue({ details: "tried another browser", match: { kind: "same_as", ticketId: "t-1" } })] }),
      contact({ openTickets: [ticket()], enrollments: [{ programId: DA.id, cohort: "Cohort 12" }] }),
    );
    expect(d.rules).toContain("15");
    expect(types(d)).toEqual(["UPDATE_TICKET"]);
    expect(action(d, "UPDATE_TICKET")).toEqual({ type: "UPDATE_TICKET", ticketId: "t-1", details: "tried another browser" });
  });
});

describe("row 16: the LLM points at a ticket outside this conversation", () => {
  it("treats the issue as new and logs the rejected suggestion", () => {
    const d = run(
      said({ issues: [issue({ match: { kind: "same_as", ticketId: "t-9" } })] }),
      contact({ openTickets: [ticket({ id: "t-9", conversationId: "conv-other" })], enrollments: [{ programId: DA.id, cohort: "Cohort 12" }] }),
    );
    expect(d.rules).toEqual(expect.arrayContaining(["16", "14"]));
    expect(types(d)).toEqual(["CREATE_TICKET"]);
  });
});

describe("row 17: the LLM is unsure which ticket ('still not working')", () => {
  const stillBroken = issue({ category: "other", summary: "Still not working", details: "still not working", vague: true, match: { kind: "unsure" } });

  it("with one open ticket here, updates it", () => {
    const d = run(said({ issues: [stillBroken] }), contact({ openTickets: [ticket()] }));
    expect(d.rules).toContain("17");
    expect(types(d)).toEqual(["UPDATE_TICKET"]);
    expect(action(d, "UPDATE_TICKET")).toEqual({ type: "UPDATE_TICKET", ticketId: "t-1", details: "still not working" });
  });

  it("with two open tickets here, asks which one", () => {
    const tickets = [ticket(), ticket({ id: "t-2", publicId: "TKT-1002", category: "payment", summary: "Refund pending" })];
    const d = run(said({ issues: [stillBroken] }), contact({ openTickets: tickets }));
    expect(d.rules).toContain("17");
    expect(types(d)).toEqual(["ASK_WHICH_TICKET"]);
    expect(d.conversation.pendingQuestion).toEqual({ kind: "which_ticket", ticketIds: ["t-1", "t-2"], details: "still not working" });
    expect(d.conversation.activeFlow).toBe("ticket");
  });

  it("then updates the one the user picks, with what they said before", () => {
    const tickets = [ticket(), ticket({ id: "t-2", publicId: "TKT-1002", category: "payment" })];
    const pending: PendingQuestion = { kind: "which_ticket", ticketIds: ["t-1", "t-2"], details: "still not working" };
    const pick = issue({ details: "the payment one", vague: true, match: { kind: "same_as", ticketId: "t-2" } });
    const d = run(said({ issues: [pick] }), contact({ openTickets: tickets }), conversation({ activeFlow: "ticket", pendingQuestion: pending }));
    expect(action(d, "UPDATE_TICKET")).toEqual({ type: "UPDATE_TICKET", ticketId: "t-2", details: "still not working\nthe payment one" });
  });

  it("ignores open tickets from other conversations", () => {
    const d = run(said({ issues: [stillBroken] }), contact({ openTickets: [ticket({ conversationId: "conv-other" })] }));
    expect(types(d)).toEqual(["ASK_CLARIFY"]);
  });
});

describe("row 18: two distinct issues in one message", () => {
  it("creates one ticket per issue", () => {
    const d = run(
      said({ issues: [issue(), issue({ category: "payment", summary: "Double charged", details: "charged twice" })] }),
      contact({ enrollments: [{ programId: DA.id, cohort: "Cohort 12" }] }),
    );
    expect(d.rules).toContain("18");
    expect(d.actions.map((a) => a.type === "CREATE_TICKET" && [a.issueIndex, a.category])).toEqual([
      [0, "login"],
      [1, "payment"],
    ]);
  });
});

describe("row 19: not enrolled, login or payment problem, or says they paid", () => {
  it.each(["login", "payment"] as const)("creates an unverified %s ticket", (category) => {
    const d = run(said({ issues: [issue({ category })] }));
    expect(d.rules).toContain("19");
    expect(action(d, "CREATE_TICKET")).toMatchObject({ category, verified: false });
  });

  it("not enrolled but says they paid: unverified ticket with the real category", () => {
    const d = run(said({ issues: [issue({ category: "recording", summary: "Can't see recordings", claimsPaid: true })] }));
    expect(d.rules).toContain("19");
    expect(action(d, "CREATE_TICKET")).toMatchObject({ category: "recording", verified: false, claimsPaid: true });
  });
});

describe("row 20: not enrolled, Recording or Other, doesn't say they paid", () => {
  it("creates no ticket and says we can't find an enrollment", () => {
    const d = run(said({ issues: [issue({ category: "recording", summary: "Can't see recordings" })] }));
    expect(d.rules).toContain("20");
    expect(types(d)).toEqual(["NOT_ENROLLED"]);
  });
});

describe("row 21: explicit stop, any time", () => {
  it("opts out and declines a pending nudge", () => {
    const d = run(said({ intents: ["opt_out"] }), contact({ pendingNudge: { id: "n-1", conversationId: "conv-other" } }));
    expect(d.rules).toContain("21");
    expect(types(d)).toEqual(["OPT_OUT"]);
    expect(d.contact.optOut).toBe(true);
    expect(d.nudge).toEqual({ id: "n-1", outcome: "declined" });
  });
});

describe("row 22: plain 'no' to a nudge", () => {
  const nudged = (over: Partial<ContactState> = {}) =>
    contact({ pendingNudge: { id: "n-1", conversationId: "conv-1" }, ...over });

  it("in the nudge's conversation: declines it and marks the contact not interested", () => {
    const d = run(said({ intents: ["decline"] }), nudged());
    expect(d.rules).toContain("22");
    expect(types(d)).toEqual(["DECLINE_NUDGE"]);
    expect(d.contact.optOut).toBe(true);
    expect(d.nudge).toEqual({ id: "n-1", outcome: "declined" });
  });

  it("'not PM, but tell me about DA' is interest, not a decline", () => {
    const d = run(said({ intents: ["decline", "program_question"], accepted: { programId: DA.id } }), nudged());
    expect(d.contact.optOut).toBe(false);
    expect(d.nudge).toEqual({ id: "n-1", outcome: "interested" });
    expect(types(d)).toEqual(["PROGRAM_INFO", "ASK_MISSING"]);
  });

  it("a plain 'no' with no pending nudge opts nobody out", () => {
    const d = run(said({ intents: ["decline"] }));
    expect(d.contact.optOut).toBe(false);
  });
});

describe("row 23: 'maybe later' to a nudge", () => {
  it("acknowledges it without opting out", () => {
    const d = run(said({ intents: ["later"] }), contact({ pendingNudge: { id: "n-1", conversationId: "conv-1" } }));
    expect(d.rules).toContain("23");
    expect(types(d)).toEqual(["ACK_LATER"]);
    expect(d.contact.optOut).toBe(false);
    expect(d.nudge).toEqual({ id: "n-1", outcome: "later" });
  });
});

describe("row 23a: interest in reply to a nudge", () => {
  it("marks the nudge interested and asks only for what's missing", () => {
    const d = run(
      said({ intents: ["lead_interest"] }),
      riya({ jobRole: null, interestedProgramId: PM.id, pendingNudge: { id: "n-1", conversationId: "conv-1" } }),
    );
    expect(d.rules).toContain("23a");
    expect(d.nudge).toEqual({ id: "n-1", outcome: "interested" });
    expect(action(d, "ASK_MISSING").fields).toEqual(["jobRole"]);
  });
});

describe("row 24: any message while a nudge is pending elsewhere", () => {
  it("closes the nudge as 'other' and handles the message normally", () => {
    const d = run(said({ intents: ["lead_interest"] }), contact({ pendingNudge: { id: "n-1", conversationId: "conv-nudge" } }));
    expect(d.rules).toContain("24");
    expect(d.nudge).toEqual({ id: "n-1", outcome: "other" });
    expect(d.contact.optOut).toBe(false);
    expect(types(d)).toEqual(["ASK_MISSING"]);
  });

  it("'no' in another conversation is not a decline", () => {
    const d = run(said({ intents: ["decline"] }), contact({ pendingNudge: { id: "n-1", conversationId: "conv-nudge" } }));
    expect(d.nudge).toEqual({ id: "n-1", outcome: "other" });
    expect(d.contact.optOut).toBe(false);
  });

  it("a nudge reply that is none of the above closes as 'other' too", () => {
    const d = run(said({ intents: ["off_topic"] }), contact({ pendingNudge: { id: "n-1", conversationId: "conv-1" } }));
    expect(d.nudge).toEqual({ id: "n-1", outcome: "other" });
  });
});

describe("row 25: fees, dates, discounts", () => {
  it("defers to the team and continues the lead flow", () => {
    const d = run(said({ intents: ["pricing"] }), contact({ name: "Riya Sharma" }), inLeadFlow(["program"]));
    expect(d.rules).toContain("25");
    expect(types(d)).toEqual(["ASK_MISSING", "DEFER_TO_TEAM"]);
    // They skipped the program question for their own: asked another way.
    expect(action(d, "ASK_MISSING").angle).toBe(true);
    expect(d.conversation.pendingQuestion).toEqual({ ...askingFor(["program"]), skipped: 1 });
  });
});

describe("row 26: off-topic or a greeting", () => {
  it("off-topic with nothing else going on: steer", () => {
    const d = run(said({ intents: ["off_topic"] }));
    expect(d.rules).toEqual(["26"]);
    expect(d.actions).toEqual([{ type: "STEER", reask: false }]);
  });

  it("a greeting with nothing else going on: greet (row 28)", () => {
    const d = run(said({ intents: ["greeting"] }));
    expect(d.rules).toEqual(["28"]);
    expect(d.actions).toEqual([{ type: "GREET" }]);
  });

  it("off-topic mid-lead: steer back, keep the question, don't repeat it straight away", () => {
    const d = run(said({ intents: ["off_topic"] }), contact(), inLeadFlow(["name", "program"]));
    expect(d.rules).toEqual(["26a"]);
    expect(d.actions).toEqual([{ type: "STEER", reask: false }]);
    expect(d.conversation.pendingQuestion).toEqual({ ...askingFor(["name", "program"]), skipped: 1 });
    expect(d.conversation.activeFlow).toBe("lead");
  });

  it("an empty turn outside any flow ('ok', 'thanks') is replied to in kind (row 28)", () => {
    expect(types(run(said()))).toEqual(["GREET"]);
  });
});

describe("row 27: asks about an existing ticket", () => {
  it("reports the contact's open tickets, from any conversation", () => {
    const d = run(said({ intents: ["ticket_status"] }), contact({ openTickets: [ticket(), ticket({ id: "t-2", conversationId: "conv-other" })] }));
    expect(d.rules).toContain("27");
    expect(action(d, "TICKET_STATUS").ticketIds).toEqual(["t-1", "t-2"]);
  });
});

// ─── The extra cases ──────────────────────────────────────────────────────────

describe("'stop messaging me, also my payment failed'", () => {
  it("does both: opts out and files the ticket", () => {
    const d = run(
      said({ intents: ["opt_out", "support_issue"], issues: [issue({ category: "payment", summary: "Payment failed" })] }),
      contact({ enrollments: [{ programId: DA.id, cohort: "Cohort 12" }] }),
    );
    expect(types(d)).toEqual(["OPT_OUT", "CREATE_TICKET"]);
    expect(d.rules.indexOf("21")).toBeLessThan(d.rules.indexOf("14"));
    expect(d.contact.optOut).toBe(true);
  });
});

describe("an enrolled learner who paid but can't see recordings", () => {
  it("gets a verified Recording ticket, with the payment claim noted", () => {
    const d = run(
      said({ issues: [issue({ category: "recording", summary: "Can't see recordings", claimsPaid: true })] }),
      contact({ enrollments: [{ programId: DA.id, cohort: "Cohort 12" }] }),
    );
    expect(action(d, "CREATE_TICKET")).toMatchObject({ category: "recording", verified: true, claimsPaid: true });
  });
});

describe("changing topic clears the pending question", () => {
  const vaguePending: PendingQuestion = {
    kind: "clarify",
    issue: { category: "other", summary: "Something's broken", details: "it's not working", claimsPaid: false, programId: null },
  };

  it("from a clarifying question to a program question, enrolled: the vague issue is filed and the new topic handled in the same reply", () => {
    const d = run(
      said({ intents: ["program_question"], accepted: { programId: PM.id } }),
      contact({ enrollments: [{ programId: DA.id, cohort: "Cohort 12" }] }),
      conversation({ activeFlow: "ticket", pendingQuestion: vaguePending }),
    );
    // Row 35: a learner with a problem isn't sold to in that chat.
    expect(types(d)).toEqual(["CREATE_TICKET", "PROGRAM_INFO"]);
    expect(action(d, "CREATE_TICKET")).toMatchObject({ category: "other", details: "it's not working", verified: true });
    expect(d.rules).toContain("35");
    expect(d.conversation.pendingQuestion).toBeNull();
  });

  it("from a clarifying question to a program question, not enrolled: the vague issue is dropped", () => {
    const d = run(said({ intents: ["program_question"], accepted: { programId: PM.id } }), contact(), conversation({ activeFlow: "ticket", pendingQuestion: vaguePending }));
    expect(types(d)).toEqual(["PROGRAM_INFO", "ASK_MISSING"]);
    expect(d.conversation.pendingQuestion).toEqual(askingFor(["jobRole", "experience"]));
  });

  it("from a lead question to a specific issue: ticket filed, lead question dropped", () => {
    const d = run(
      said({ intents: ["support_issue"], issues: [issue()] }),
      contact({ name: "Riya Sharma", enrollments: [{ programId: DA.id, cohort: "Cohort 12" }] }),
      inLeadFlow(["program", "email"]),
    );
    expect(types(d)).toEqual(["CREATE_TICKET"]);
    expect(d.conversation.pendingQuestion).toBeNull();
    expect(d.conversation.activeFlow).toBe("none");
  });

  it("a question in the same flow keeps it (pricing doesn't switch flows)", () => {
    const d = run(said({ intents: ["pricing"] }), contact(), inLeadFlow(["name", "program"]));
    expect(d.conversation.activeFlow).toBe("lead");
  });
});

describe("an extraction failure in the middle of a lead", () => {
  it("stays in the lead flow with the same question and the same focus", () => {
    const conv = inLeadFlow(["email", "experience"], { focusLeadId: "lead-pm" });
    const d = run({ ok: false, error: "bad json" }, riya({ email: null, leads: [lead()] }), conv);
    expect(d.conversation).toEqual({
      activeFlow: "lead",
      pendingQuestion: askingFor(["email", "experience"]),
      focus: { leadId: "lead-pm" },
      refusals: {},
    });
    expect(types(d)).toEqual(["FALLBACK_STAY"]);
  });

  it("doesn't switch intent because of the error, even with a ticket question pending", () => {
    const pending: PendingQuestion = {
      kind: "clarify",
      issue: { category: "other", summary: "x", details: "y", claimsPaid: false, programId: null },
    };
    const d = run({ ok: false, error: "timeout" }, contact(), conversation({ activeFlow: "ticket", pendingQuestion: pending }));
    expect(d.conversation.activeFlow).toBe("ticket");
    expect(d.conversation.pendingQuestion).toEqual(pending);
    expect(types(d)).toEqual(["FALLBACK_STAY"]);
  });
});

describe("a lead with unverified values", () => {
  it("is created, and the unverified values are in the recap instead of a separate echo", () => {
    const d = run(
      said({
        accepted: { email: "riya@example.com", yearsExperience: 3 },
        unverified: [
          { field: "email", value: "riya@example.com", quote: "riya at example dot com" },
          { field: "experience", value: 3, quote: "teen saal" },
        ],
      }),
      riya({ email: null, yearsExperience: null, interestedProgramId: PM.id }),
      inLeadFlow(["email", "experience"]),
    );
    const created = action(d, "CREATE_LEAD");
    expect(created.lead.email).toBe("riya@example.com");
    expect(created.lead.yearsExperience).toBe(3);
    expect(d.echo).toEqual([]);
  });
});

describe("withdrawn leads are invisible", () => {
  it("a withdrawn lead is not 'already a lead'", () => {
    const d = run(said({ intents: ["lead_interest"], accepted: { programId: PM.id } }), riya({ leads: [lead({ status: "withdrawn" })] }));
    expect(types(d)).toEqual(["CREATE_LEAD"]);
  });

  it("a withdrawn focus lead takes no corrections", () => {
    const d = run(
      said({ accepted: { email: "new@example.com" } }),
      riya({ leads: [lead({ status: "withdrawn" })] }),
      conversation({ focusLeadId: "lead-pm" }),
    );
    expect(types(d)).not.toContain("UPDATE_LEAD");
  });
});

describe("decide() is pure", () => {
  it("doesn't change its input and gives the same answer twice", () => {
    const input: DecideInput = {
      contact: riya({ leads: [lead()], openTickets: [ticket()], pendingNudge: { id: "n-1", conversationId: "conv-2" } }),
      conversation: inLeadFlow(["email"], { focusLeadId: "lead-pm" }),
      programs: PROGRAMS,
      understanding: said({ intents: ["opt_out", "support_issue"], accepted: { email: "x@example.com" }, issues: [issue({ match: { kind: "unsure" } })] }),
    };
    const snapshot = structuredClone(input);
    const first = decide(input);
    expect(input).toEqual(snapshot);
    expect(decide(input)).toEqual(first);
  });
});

describe("row 2a: refusing a detail ('I won't share my email')", () => {
  const almost = (over: Partial<ContactState> = {}) => riya({ email: null, interestedProgramId: PM.id, ...over });

  it("first refusal: asks once more and says why we need it", () => {
    const d = run(said({ refusedFields: ["email"] }), almost(), inLeadFlow(["email"]));
    expect(d.rules).toContain("2a");
    expect(action(d, "ASK_MISSING")).toMatchObject({ fields: ["email"], explain: ["email"] });
    expect(d.conversation.refusals).toEqual({ email: 1 });
  });

  it("second refusal: stops asking, keeps what we have, no lead", () => {
    const d = run(
      said({ refusedFields: ["email"], accepted: { jobRole: "Lead Analyst at Acme" } }),
      almost(),
      inLeadFlow(["email"], { refusals: { email: 1 } }),
    );
    expect(types(d)).toEqual(["STOP_ASKING"]);
    expect(action(d, "STOP_ASKING").fields).toEqual(["email"]);
    expect(d.contact.set).toEqual({ jobRole: "Lead Analyst at Acme" }); // kept
    expect(d.conversation).toMatchObject({ activeFlow: "none", pendingQuestion: null, refusals: { email: 2 } });
  });

  it("after two refusals, never asks for it again, but still asks for the others", () => {
    const later = run(said({ intents: ["lead_interest"] }), almost(), conversation({ refusals: { email: 2 } }));
    expect(types(later)).toEqual(["STOP_ASKING"]);
    expect(later.conversation.pendingQuestion).toBeNull();

    const others = run(said({ intents: ["lead_interest"] }), almost({ jobRole: null }), conversation({ refusals: { email: 2 } }));
    expect(action(others, "ASK_MISSING").fields).toEqual(["jobRole"]);
    expect(types(others)).not.toContain("STOP_ASKING");
  });

  it("asks at most twice in total, whatever the user says", () => {
    let conv = inLeadFlow(["email"]);
    let asks = 1; // the original question
    for (let i = 0; i < 5; i++) {
      const d = run(said({ refusedFields: ["email"] }), almost(), conv);
      asks += d.actions.filter((a) => a.type === "ASK_MISSING" && a.fields.includes("email")).length;
      conv = conversation({ activeFlow: d.conversation.activeFlow, pendingQuestion: d.conversation.pendingQuestion, refusals: d.conversation.refusals });
    }
    expect(asks).toBe(2);
  });

  it("if they share it later, carries on and creates the lead", () => {
    const d = run(said({ accepted: { email: "riya@example.com" } }), almost(), conversation({ refusals: { email: 2 } }));
    expect(types(d)).toEqual(["CREATE_LEAD"]);
    expect(d.conversation.refusals).toEqual({});
  });
});

describe("row 25a: a learner asks about their own course ('when's my next session?')", () => {
  it("enrolled: the team will help, no steering back to courses", () => {
    const d = run(said({ intents: ["course_question"] }), contact({ enrollments: [{ programId: DA.id, cohort: "Cohort 12" }] }));
    expect(d.rules).toContain("25a");
    expect(d.actions).toEqual([{ type: "DEFER_TO_TEAM", topic: "course" }]);
  });

  it("not enrolled: we can't find an enrollment for this number", () => {
    const d = run(said({ intents: ["course_question"] }));
    expect(types(d)).toEqual(["NOT_ENROLLED"]);
  });

  it("mid-lead: answered, and the lead question is asked again", () => {
    const d = run(said({ intents: ["course_question"] }), contact({ enrollments: [{ programId: DA.id, cohort: null }] }), inLeadFlow(["name", "program"]));
    expect(types(d)).toEqual(["ASK_MISSING", "DEFER_TO_TEAM"]);
  });
});

// ─── It can never create a lead with a missing field ─────────────────────────

// A small seeded random generator, so a failure can be replayed.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("never a lead with a missing or invalid field, whatever the input", () => {
  const any = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  // Mostly the good value (the first), sometimes anything from the list, so
  // complete leads are common and junk still turns up in every field.
  const pick = <T,>(r: () => number, xs: readonly T[]): T => (r() < 0.6 ? xs[1] ?? xs[0]! : any(r, xs));
  const some = <T,>(r: () => number, xs: readonly T[]): T[] => xs.filter(() => r() < 0.3);

  // Good values, junk values and nothing at all, for every field.
  const NAMES = [null, "Riya Sharma", "", "ok", "a", "Data Analytics", "R1ya!"] as const;
  const EMAILS = [null, "riya@example.com", "", "riya@", "not an email"] as const;
  const YEARS = [null, 0, 3, 1.5, -1, 51, Number.NaN] as const;
  const ROLES = [null, "Analyst at Acme", "", "yes", "5"] as const;
  const PHONES = ["", "+919990000011", "12345"] as const;
  const PROGRAM_IDS = [null, PM.id, DA.id, OLD.id, "p-unknown"] as const;
  const INTENTS: Intent[] = ["lead_interest", "program_question", "support_issue", "ticket_status", "pricing", "course_question", "opt_out", "decline", "later", "greeting", "off_topic"];
  const FIELDS: LeadField[] = ["name", "email", "experience", "jobRole", "program"];

  it("holds for 20,000 random turns", () => {
    const r = rng(20261217);
    let created = 0;
    for (let i = 0; i < 20_000; i++) {
      const accepted: ValidationResult["accepted"] = {};
      if (r() < 0.4) accepted.name = pick(r, NAMES) ?? undefined;
      if (r() < 0.4) accepted.email = pick(r, EMAILS) ?? undefined;
      if (r() < 0.4) accepted.yearsExperience = pick(r, YEARS) ?? undefined;
      if (r() < 0.4) accepted.jobRole = pick(r, ROLES) ?? undefined;
      if (r() < 0.4) accepted.programId = pick(r, PROGRAM_IDS) ?? undefined;
      const enrolledIn = r() < 0.2 ? any(r, [PM.id, DA.id]) : null;
      const leads: LeadRow[] = r() < 0.3 ? [lead({ programId: pick(r, [PM.id, DA.id]), status: any(r, ["active", "withdrawn"] as const) })] : [];
      const d = run(
        said({ intents: some(r, INTENTS), accepted, wrongFields: r() < 0.2 ? some(r, FIELDS) : [], refusedFields: r() < 0.2 ? some(r, FIELDS) : [], programChange: any(r, [null, null, "correction", "additional"] as const) }),
        contact({
          phone: pick(r, PHONES),
          name: pick(r, NAMES),
          email: pick(r, EMAILS),
          yearsExperience: pick(r, YEARS),
          jobRole: pick(r, ROLES),
          interestedProgramId: pick(r, PROGRAM_IDS),
          enrollments: enrolledIn ? [{ programId: enrolledIn, cohort: null }] : [],
          leads,
        }),
        conversation({
          activeFlow: any(r, ["none", "lead", "ticket"] as const),
          focusLeadId: r() < 0.5 ? "lead-pm" : null,
          refusals: r() < 0.2 ? { [any(r, FIELDS)]: any(r, [1, 2]) } : {},
        }),
      );
      for (const a of d.actions) {
        if (a.type !== "CREATE_LEAD") continue;
        created++;
        // ...and never one the contact is enrolled in or already has.
        expect(d.actions.filter((x) => x.type === "CREATE_LEAD"), `case ${i}`).toHaveLength(1);
        expect(leads.some((x) => x.status === "active" && x.programId === a.lead.programId), `case ${i}`).toBe(false);
        const l = a.lead;
        expect(l.name, `case ${i}`).toBe("Riya Sharma");
        expect(l.email, `case ${i}`).toBe("riya@example.com");
        expect([0, 3, 1.5], `case ${i}`).toContain(l.yearsExperience);
        expect(l.jobRole, `case ${i}`).toBe("Analyst at Acme");
        expect(l.phone, `case ${i}`).toBe("+919990000011");
        expect([PM.id, DA.id], `case ${i}`).toContain(l.programId);
        expect(l.programId, `case ${i}`).not.toBe(enrolledIn);
      }
    }
    expect(created).toBeGreaterThan(1000); // the generator does reach CREATE_LEAD
  });
});

describe("a nudge as the last question", () => {
  it("an extraction failure keeps it, and the flow stays 'none'", () => {
    const nudge: PendingQuestion = { kind: "nudge", text: "Still interested in Product Management?" };
    const d = run({ ok: false, error: "timeout" }, contact(), conversation({ pendingQuestion: nudge }));
    expect(d.conversation.pendingQuestion).toEqual(nudge);
    expect(d.conversation.activeFlow).toBe("none");
  });
});

describe("row 26a: off-topic while we wait on a question", () => {
  const enrolled = contact({ ...RIYA, enrollments: [{ programId: DA.id, cohort: "Cohort 12" }] });
  const waiting: [string, PendingQuestion, ContactState, ConversationState["activeFlow"]][] = [
    ["a detail", askingFor(["email"]), contact(), "lead"],
    ["a confirmation", { kind: "confirm", field: "email", value: "riya@example.com" }, contact(), "lead"],
    ["which ticket", { kind: "which_ticket", ticketIds: ["t-1", "t-2"], details: "still broken" },
      contact({ ...enrolled, openTickets: [ticket(), ticket({ id: "t-2", publicId: "TKT-1002" })] }), "ticket"],
  ];

  it("waiting on a nudge: the nudge counts as answered (row 24), and we ask again", () => {
    const nudge: PendingQuestion = { kind: "nudge", text: "Still interested in Product Management?" };
    const d = run(said({ intents: ["off_topic"] }), contact({ pendingNudge: { id: "n-1", conversationId: "conv-1" } }), conversation({ pendingQuestion: nudge }));
    expect(d.rules).toEqual(["24", "26a"]);
    expect(d.actions).toEqual([{ type: "STEER", reask: true }]);
    expect(d.nudge).toEqual({ id: "n-1", outcome: "other" });
    expect(d.conversation.pendingQuestion).toEqual(nudge);
  });

  it.each(waiting)("waiting on %s: steer back, keep the question, change nothing", (_what, question, c, flow) => {
    const d = run(said({ intents: ["off_topic"] }), c, conversation({ activeFlow: flow, pendingQuestion: question }));
    expect(d.rules).toEqual(["26a"]);
    // A lead question isn't repeated straight away; a ticket question is.
    const lead = question.kind === "fields" || question.kind === "confirm";
    expect(d.actions).toEqual([{ type: "STEER", reask: !lead }]);
    expect(d.conversation.pendingQuestion).toEqual(lead ? { ...question, skipped: 1 } : question);
    expect(d.conversation.activeFlow).toBe(flow);
    expect(d.contact).toEqual({ set: {}, clear: [], interestedProgramId: null, optOut: false });
    expect(d.nudge).toBeNull();
  });

  it("a greeting alongside off-topic is still off-topic only", () => {
    const d = run(said({ intents: ["off_topic", "greeting"] }), contact(), inLeadFlow(["email"]));
    expect(d.rules).toEqual(["26a"]);
  });

  it("not when the message also gives something: that's handled as usual", () => {
    const d = run(said({ intents: ["off_topic"], accepted: { email: "riya@example.com" } }), contact(), inLeadFlow(["email"]));
    expect(d.rules).not.toContain("26a");
  });

  it("waiting on a clarifying question: the vague issue is still filed (one question only)", () => {
    const pending: PendingQuestion = {
      kind: "clarify",
      issue: { category: "other", summary: "Something's broken", details: "it's not working", claimsPaid: false, programId: null },
    };
    const d = run(said({ intents: ["off_topic"] }), enrolled, conversation({ activeFlow: "ticket", pendingQuestion: pending }));
    expect(types(d)).toEqual(["CREATE_TICKET", "STEER"]);
    expect(d.rules).not.toContain("26a");
  });
});

describe("row 26b: off-topic but names one of our programs", () => {
  it("'is PM good for a fresher?' is a program question, not off-topic", () => {
    const d = run(said({ intents: ["off_topic"], accepted: { programId: PM.id } }));
    expect(d.rules).toContain("26b");
    expect(types(d)).not.toContain("STEER");
    expect(d.conversation.activeFlow).toBe("lead");
  });

  it("not when it's a support issue", () => {
    const d = run(said({ intents: ["off_topic"], accepted: { programId: PM.id }, issues: [issue()] }), contact({ enrollments: [{ programId: PM.id, cohort: "C1" }] }));
    expect(d.rules).not.toContain("26b");
  });
});

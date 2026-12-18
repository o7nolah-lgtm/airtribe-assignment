// Bugs from testing the live site, 2026-12-18. The user's exact words are in
// each test's name; decide() gets what the extractor reads from them.

import { describe, expect, it } from "vitest";
import { buildBrief, buildWriterMessage, checkReply } from "../llm/reply";
import { blockLines, fillSlots, templateReply, type ProgramInfo, type ReplyInput } from "../llm/templates";
import { earlierContext } from "../pipeline/state";
import { shownMessages } from "../ui/messages";
import type { ValidationResult } from "../validation/extraction";
import type { PendingQuestion } from "../validation/types";
import { decide } from "./decide";
import type { Action, ContactState, ConversationState, Decision, Intent, Issue, LeadRow, TicketRow, Understanding } from "./types";

const PM: ProgramInfo = { id: "p-pm", slug: "product-management", name: "Product Management", active: true, description: "Product thinking." };
const contact = (over: Partial<ContactState> = {}): ContactState => ({
  id: "c-1", phone: "+919990000016", name: "Kavya Iyer", email: null, yearsExperience: 3, jobRole: "Analyst",
  interestedProgramId: PM.id, notInterested: false, enrollments: [], leads: [], openTickets: [], pendingNudge: null, ...over,
});
const conv = (over: Partial<ConversationState> = {}): ConversationState => ({
  id: "conv-1", activeFlow: "none", pendingQuestion: null, focusLeadId: null, refusals: {}, ...over,
});
const said = (intents: Intent[], more: { issues?: Issue[]; accepted?: ValidationResult["accepted"] } = {}): Understanding => ({
  ok: true, intents, details: { accepted: more.accepted ?? {}, unverified: [], rejected: [], flags: [] },
  wrongFields: [], refusedFields: [], programChange: null, issues: more.issues ?? [],
});
const run = (u: Understanding, c = contact(), cv = conv()) => decide({ contact: c, conversation: cv, programs: [PM], understanding: u });
const types = (d: Decision) => d.actions.map((a) => a.type);
const replyInput = (d: Decision, over: Partial<ReplyInput> = {}): ReplyInput => ({ decision: d, programs: [PM], leads: [], tickets: [], createdTicketIds: ["TKT-1001"], previousQuestion: null, ...over });
const loading: Issue = { category: "other", summary: "Course page stuck on loading", details: "Stuck on loading", vague: true, claimsPaid: false, programId: null, match: { kind: "new" } };

describe('1. "nahi rehne do, mujhe message mat karna": an opt-out ends the turn', () => {
  const askedEmail: PendingQuestion = { kind: "fields", fields: ["name", "email"] };

  it("asks nothing and clears the pending question", () => {
    const d = run(said(["opt_out", "decline"]), contact(), conv({ activeFlow: "lead", pendingQuestion: askedEmail }));
    expect(types(d)).toEqual(["OPT_OUT"]);
    expect(d.contact.optOut).toBe(true);
    expect(d.conversation.pendingQuestion).toBeNull();
    expect(d.conversation.activeFlow).toBe("none");
    const brief = buildBrief(replyInput(d));
    expect(brief.questionRule).toBe("none");
    expect(templateReply(replyInput(d))).not.toMatch(/\?/);
  });

  it("still files a problem in the same message, without a clarifying question", () => {
    const learner = contact({ enrollments: [{ programId: PM.id, cohort: "Cohort 8" }] });
    const d = run(said(["opt_out", "support_issue"], { issues: [loading] }), learner, conv({ pendingQuestion: askedEmail }));
    expect(types(d)).toEqual(["OPT_OUT", "CREATE_TICKET"]);
    expect(d.conversation.pendingQuestion).toBeNull();
  });
});

describe('2. "ok" or "thanks" once the lead or ticket is done: a short close, no restart', () => {
  const lead: LeadRow = { id: "lead-1", programId: PM.id, status: "active", name: "Kavya Iyer", email: "kavya@example.com", phone: "+919990000016", yearsExperience: 3, jobRole: "Analyst" };
  const ticket: TicketRow = { id: "t-1", publicId: "TKT-1001", conversationId: "conv-1", category: "login", summary: "Can't log in" };

  it.each([
    ["ok", ["agreement"]],
    ["thanks", ["greeting"]],
  ] as const)('"%s" after the lead was created', (_words, intents) => {
    const d = run(said([...intents]), contact({ leads: [lead] }), conv({ focusLeadId: lead.id }));
    expect(d.actions).toEqual([{ type: "GREET", done: true }]);
    const text = templateReply(replyInput(d));
    expect(text).not.toMatch(/\?|What brought|What brings/);
    expect(buildBrief(replyInput(d)).questionRule).toBe("none");
  });

  it('"thanks" after a ticket was raised in this chat', () => {
    const d = run(said(["greeting"]), contact({ openTickets: [ticket] }));
    expect(d.actions).toEqual([{ type: "GREET", done: true }]);
  });

  it("a hello in a new chat still starts the conversation", () => {
    const d = run(said(["greeting"]));
    expect(d.actions).toEqual([{ type: "GREET" }]);
    expect(templateReply(replyInput(d))).toMatch(/\?$/);
  });
});

describe("3. the reply writer's context", () => {
  const ask: Action = { type: "ASK_MISSING", fields: ["email"], rejected: [], explain: [], angle: false };
  const d = run(said(["lead_interest"], { accepted: { programId: PM.id } }), contact({ jobRole: "Analyst", yearsExperience: 3 }));
  const input = replyInput({ ...d, actions: [ask] }, {
    about: { name: "Kavya Iyer", hasEmail: true, leadIn: [PM.id], openTickets: ["Can't log in"] },
    recent: Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? ("bot" as const) : ("user" as const), text: `line ${i + 1}` })),
    earlier: [{ role: "user", text: "I asked about PM last week" }],
  });
  const brief = buildBrief(input);
  const message = buildWriterMessage(brief, { language: "English", userMessage: "hi", recent: input.recent!, earlier: input.earlier });

  it("has their name, what we have, their lead and their open tickets", () => {
    expect(brief.aboutThem).toContain("Name: Kavya Iyer");
    expect(brief.aboutThem).toContain("Email: we have it");
    expect(brief.aboutThem).toContain("Already a lead for: Product Management");
    expect(brief.aboutThem).toContain("Open tickets: Can't log in");
  });

  it("has the last 12 messages, and an earlier chat marked as older", () => {
    for (let i = 1; i <= 12; i++) expect(message).toContain(`line ${i}`);
    expect(message).toMatch(/<earlier_chat>\n\(an earlier conversation, older\)\nuser: I asked about PM last week/);
    expect(message.indexOf("<earlier_chat>")).toBeLessThan(message.indexOf("<recent_chat>"));
  });

  it("the earlier chat only while this one is new", () => {
    const earlier = [{ role: "user" as const, text: "old" }];
    expect(earlierContext([], earlier)).toEqual(earlier);
    expect(earlierContext([{ role: "bot" }], earlier)).toEqual(earlier);
    expect(earlierContext([{ role: "user" }], earlier)).toEqual([]);
  });
});

describe("4. the template reply waits behind the typing dots", () => {
  const msgs = [
    { id: 1, role: "user" as const, status: "processed" },
    { id: 2, role: "bot" as const, status: "template" },
  ];
  it("is hidden while the server is still working, and shown once it has stopped", () => {
    expect(shownMessages(msgs, true).map((m) => m.id)).toEqual([1]);
    expect(shownMessages(msgs, false).map((m) => m.id)).toEqual([1, 2]);
    expect(shownMessages([{ id: 3, role: "bot" as const, status: "final" }], true)).toHaveLength(1);
  });
});

describe('5. "Ugh, still stuck on loading? ...": a short question in passing', () => {
  const created: Action = { type: "CREATE_TICKET", issueIndex: 0, category: "other", summary: "Course page stuck on loading", details: "", verified: true, claimsPaid: false, programId: null, cohort: null };
  const d = { ...run(said(["support_issue"])), actions: [created] };
  const brief = buildBrief(replyInput(d));
  const check = (t: string) => checkReply(t, brief, { userMessage: "the course page is stuck on loading", actions: [created] });

  it("is allowed when no question is required", () => {
    expect(brief.questionRule).toBe("optional");
    expect(check("Ugh, still stuck on loading? I've raised ticket {{ticket_1}} for it, and the team will get back to you.")).toBeNull();
  });

  it("a long question in the middle is still refused", () => {
    expect(check("Is the course page still stuck on loading every single time you open it on your laptop? I've raised ticket {{ticket_1}}.")).toBe("the question isn't at the end");
  });
});

describe("6. the lead summary and ticket list stand on their own lines", () => {
  it("puts a line break before and after them", () => {
    expect(blockLines("Thanks! {{recap}} The team will reach out.")).toBe("Thanks!\n{{recap}}\nThe team will reach out.");
    expect(blockLines("Which one is it? {{ticket_list}}")).toBe("Which one is it?\n{{ticket_list}}");
    expect(blockLines("Here:\n{{recap}}\nDone.")).toBe("Here:\n{{recap}}\nDone.");
    expect(fillSlots(blockLines("Thanks! {{recap}} Bye."), { recap: "Name: Kavya\nEmail: k@example.com" })).toBe("Thanks!\nName: Kavya\nEmail: k@example.com\nBye.");
  });
});

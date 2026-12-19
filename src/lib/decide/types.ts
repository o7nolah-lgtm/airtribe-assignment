// Inputs and outputs of decide() (PLAN.md §2). Plain data, no I/O.

import type { RejectedDetail, ValidationResult } from "../validation/extraction";
import type { LeadField, PendingIssue, PendingQuestion, ProgramRef, TicketCategory } from "../validation/types";

// ─── What the LLM understood from this turn, after step 2 validation ──────────

export type Intent =
  | "lead_interest" //    wants to join, or to be contacted about a program
  | "program_question" // "tell me about X", "what courses do you have"
  | "support_issue" //    reports a problem (details in `issues`)
  | "ticket_status" //    asks about a ticket they already have
  | "pricing" //          fees, dates, discounts, policies
  | "course_question" //  a learner's question about their own course: sessions, schedule, assignments
  | "goodbye" //          ends the chat: "bye"
  | "opt_out" //          an explicit "stop" / "don't contact me"
  | "decline" //          a plain "no" (matters only as a reply to a nudge)
  | "later" //            "maybe later"
  | "agreement" //        "ok", "sure", "haan": agrees, in any language
  | "exploring" //        browsing, unsure which program, "is it worth it?" with no program named
  | "emergency" //        someone's life, health or safety is at risk
  | "about_me" //         asks what we know about them, or about their own lead
  | "greeting"
  | "off_topic";

export type Issue = {
  category: TicketCategory;
  summary: string;
  details: string;
  vague: boolean; //       too unclear to file without one question
  claimsPaid: boolean; //  "I paid but..." — kept apart from the category
  programId: string | null; // a program the user named, to pick the enrollment
  // The LLM's guess at which open ticket this is. Code checks it.
  match: { kind: "new" } | { kind: "same_as"; ticketId: string } | { kind: "unsure" };
};

export type Understanding =
  | { ok: false; error: string } // extraction failed, timed out or failed Zod
  | {
      ok: true;
      intents: Intent[];
      details: ValidationResult; // accepted / unverified / rejected lead details
      wrongFields: LeadField[]; //  "that email is wrong" (with or without a new one)
      refusedFields: LeadField[]; // "I won't share my email"
      programChange: "correction" | "additional" | null; // "I meant DA" / "also DA"
      issues: Issue[];
    };

// ─── What we know already, read from the database before deciding ────────────

export type LeadRow = {
  id: string;
  programId: string;
  status: "active" | "withdrawn";
  name: string;
  email: string;
  phone: string;
  yearsExperience: number;
  jobRole: string;
};

export type TicketRow = {
  id: string;
  publicId: string;
  conversationId: string;
  category: TicketCategory;
  summary: string;
};

export type ContactState = {
  id: string;
  phone: string;
  name: string | null;
  email: string | null;
  yearsExperience: number | null;
  jobRole: string | null;
  interestedProgramId: string | null;
  notInterested: boolean;
  enrollments: { programId: string; cohort: string | null }[];
  leads: LeadRow[]; //       all of them, withdrawn included; decide() hides withdrawn
  openTickets: TicketRow[]; // open tickets in any of this contact's conversations
  pendingNudge: { id: string; conversationId: string } | null;
};

export type Flow = "none" | "lead" | "ticket";

export type ConversationState = {
  id: string;
  activeFlow: Flow;
  pendingQuestion: PendingQuestion | null;
  focusLeadId: string | null; // the lead being discussed, for corrections
  refusals: Refusals; //         how often each detail was refused here (row 2a)
};

export type Refusals = Partial<Record<LeadField, number>>;

export type DecideInput = {
  contact: ContactState;
  conversation: ConversationState;
  programs: ProgramRef[];
  understanding: Understanding;
};

// ─── What decide() returns ────────────────────────────────────────────────────

// A lead with all six fields, each checked again by code. CREATE_LEAD can only
// carry one of these, and completeLead() is the only place that builds one.
export type CompleteLead = {
  programId: string;
  name: string;
  email: string;
  phone: string;
  yearsExperience: number;
  jobRole: string;
};

export type PersonDetails = { name?: string; email?: string; yearsExperience?: number; jobRole?: string };

export type Action =
  | { type: "FALLBACK_STAY" } //                                       row 1
  // Row 2. `explain`: fields refused once, asked again with the reason we need them (row 2a).
  // `angle`: they skipped this same question last turn; ask it another way.
  | { type: "ASK_MISSING"; fields: LeadField[]; rejected: RejectedDetail[]; explain: LeadField[]; angle: boolean; agreed?: true }
  | { type: "STOP_ASKING"; fields: LeadField[] } //                    row 2a: refused twice, kept what we have
  | { type: "ASK_PROGRAM"; options: string[] } //                       row 3 (program ids)
  | { type: "CREATE_LEAD"; lead: CompleteLead; reactivateLeadId: string | null } // 4
  | { type: "UPDATE_LEAD"; leadId: string; changes: PersonDetails } //  row 5
  | { type: "ALREADY_LEAD"; leadId: string } //                         row 6
  | { type: "ALREADY_ENROLLED"; programId: string } //                   row 7
  | { type: "PROGRAM_INFO"; programId: string } //                      row 9
  // Row 10. With reactivateLeadId: withdraw leadId and bring that withdrawn
  // row back with these details instead (the unique key still covers it).
  | { type: "MOVE_LEAD"; leadId: string; toProgramId: string; reactivateLeadId: string | null; changes: PersonDetails }
  | { type: "MERGE_INTO_EXISTING"; fromLeadId: string; intoLeadId: string; changes: PersonDetails } // 11
  | { type: "ASK_CLARIFY"; issue: PendingIssue } //                     row 13
  | {
      type: "CREATE_TICKET"; //                                         rows 14, 18, 19
      issueIndex: number;
      category: TicketCategory;
      summary: string;
      details: string;
      verified: boolean;
      claimsPaid: boolean;
      programId: string | null;
      cohort: string | null;
    }
  | { type: "UPDATE_TICKET"; ticketId: string; details: string } //     rows 15, 17
  | { type: "ASK_WHICH_TICKET"; ticketIds: string[] } //                row 17
  | { type: "NOT_ENROLLED" } //                                         row 20
  | { type: "OPT_OUT" } //                                              row 21
  | { type: "DECLINE_NUDGE" } //                                        row 22
  | { type: "ACK_LATER" } //                                            row 23
  | { type: "DEFER_TO_TEAM"; topic: "pricing" | "course" } //          rows 25, 25a
  | { type: "STEER"; reask: boolean } //  rows 26, 26a: reask = ask the pending question again
  | { type: "TICKET_STATUS"; ticketIds: string[] } //                   row 27
  | { type: "GREET"; done?: true } //      done: the lead or ticket here is done; close, don't restart                                                row 28
  | { type: "EMERGENCY" } //                                            row 29
  | { type: "EXPLORE" } //               row 30: unsure, role unknown: ask about their work
  | { type: "SUGGEST_PROGRAM"; programId: string } // row 31: unsure, role known: suggest one
  | { type: "OFFER_CALL"; programId: string } //  row 32: ask before asking for contact details
  | { type: "RESPECT_NO" }; //                     row 33: a "no" outside a nudge: stop asking

export type ActionType = Action["type"];

export type NudgeOutcome = "interested" | "declined" | "later" | "other";

// Where focus_lead_id points after this turn. A new lead has no id until
// it's inserted, so the writer fills that one in.
export type FocusLead = { leadId: string | null } | { newLead: true };

export type Decision = {
  rules: string[]; //  every rule that fired, in order, for the decision log
  actions: Action[];
  contact: {
    set: PersonDetails; //            valid details from this turn
    clear: LeadField[]; //            "that's wrong" with no new value (row 3c)
    interestedProgramId: string | null; // null = leave as it is
    optOut: boolean; //               set not_interested_at
  };
  nudge: { id: string; outcome: NudgeOutcome } | null;
  conversation: { activeFlow: Flow; pendingQuestion: PendingQuestion | null; focus: FocusLead; refusals: Refusals };
  // Unverified values to repeat back in this reply (row 3a). Empty when the
  // lead recap is shown, since the recap already lists every value.
  echo: { field: LeadField; value: unknown }[];
};

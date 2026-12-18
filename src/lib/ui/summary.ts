// One plain sentence for the top of the decision panel, built by code from
// what the decision logged: "Asked about Product Management, saved the name,
// asked for the email." Technical details sit below it in the panel.

import type { Action } from "../decide/types";
import type { AcceptedDetails, RejectedDetail, UnverifiedDetail } from "../validation/extraction";
import type { LeadField, RejectReason } from "../validation/types";

// A bot_decisions row as the decisions API returns it (dates as strings).
export type DecisionRecord = {
  id: string;
  intents: string[];
  extracted: { accepted: AcceptedDetails; unverified: UnverifiedDetail[] } | null;
  rejected: RejectedDetail[] | null;
  actions: Action[] | null;
  rulesFired: string[];
  outcome: "applied" | "no_change" | "failed";
  error: string | null;
  extractionFallback: boolean;
  replyFallback: boolean;
};

export type SummaryContext = {
  programName: (id: string) => string;
  // Public ids of the tickets this decision created, by issue index.
  ticketId: (issueIndex: number) => string | null;
  failureTitle?: string; // what the UI says for this error kind
};

export const FIELD_WORDS: Record<LeadField, string> = {
  name: "name",
  email: "email",
  experience: "experience",
  jobRole: "role",
  program: "program",
};

export const REASON_WORDS: Record<RejectReason, string> = {
  not_in_message: "not in the message",
  bad_confirmation: "the yes didn't match the question",
  mismatch: "doesn't match what they typed",
  filler: "filler, not a real answer",
  bad_format: "wrong format",
  too_short: "too short",
  too_long: "too long",
  out_of_range: "out of range",
  is_program: "a program name, not a person",
  ambiguous_program: "could be more than one program",
  unknown_program: "not one of our programs",
};

const ACCEPTED_FIELDS: [keyof AcceptedDetails, LeadField][] = [
  ["name", "name"],
  ["email", "email"],
  ["yearsExperience", "experience"],
  ["jobRole", "jobRole"],
];

// "the name", "the name and email", "the name, email and role"
export function list(words: string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

const theFields = (fields: LeadField[]) => `the ${list(fields.map((f) => FIELD_WORDS[f]))}`;

function actionClause(a: Action, c: SummaryContext): string | null {
  switch (a.type) {
    case "FALLBACK_STAY":
      return "couldn't read the message, so stayed on the last question";
    case "ASK_MISSING":
      return a.fields.length ? `asked for ${theFields(a.fields)}${a.angle ? " another way" : ""}` : null;
    case "STOP_ASKING":
      return `stopped asking for ${theFields(a.fields)}`;
    case "ASK_PROGRAM":
      return "asked which program";
    case "CREATE_LEAD":
      return `created the ${c.programName(a.lead.programId)} lead`;
    case "UPDATE_LEAD":
      return "updated the lead";
    case "ALREADY_LEAD":
      return "said they're already on the list";
    case "ALREADY_ENROLLED":
      return `said they're already enrolled in ${c.programName(a.programId)}`;
    case "PROGRAM_INFO":
      return null; // said up front: "asked about X"
    case "MOVE_LEAD":
      return `moved the lead to ${c.programName(a.toProgramId)}`;
    case "MERGE_INTO_EXISTING":
      return "merged into the lead they already had";
    case "ASK_CLARIFY":
      return `asked one question about the ${a.issue.category} issue`;
    case "CREATE_TICKET": {
      const id = c.ticketId(a.issueIndex);
      return `created ${a.verified ? "a" : "an unverified"} ${a.category} ticket${id ? ` ${id}` : ""}`;
    }
    case "UPDATE_TICKET":
      return "added the details to the open ticket";
    case "ASK_WHICH_TICKET":
      return "asked which ticket they mean";
    case "NOT_ENROLLED":
      return "found no enrollment for this number";
    case "OPT_OUT":
      return "marked them not interested";
    case "DECLINE_NUDGE":
      return "took the no and marked them not interested";
    case "ACK_LATER":
      return "said we'll leave it for now";
    case "DEFER_TO_TEAM":
      return a.topic === "pricing" ? "said the team will confirm fees and dates" : "passed the course question to the team";
    case "STEER":
      return a.reask ? "steered back and asked the question again" : "steered back to programs and support";
    case "TICKET_STATUS":
      return "gave the ticket status";
    case "GREET":
      return a.done ? "closed the chat warmly" : "greeted them and asked what they need";
    case "EMERGENCY":
      return "pointed them to emergency services";
    case "EXPLORE":
      return "asked about their work";
    case "SUGGEST_PROGRAM":
      return `suggested ${c.programName(a.programId)}`;
    case "OFFER_CALL":
      return `offered a call about ${c.programName(a.programId)}`;
    case "RESPECT_NO":
      return "took the no and stopped asking";
  }
}

export function summarize(d: DecisionRecord, c: SummaryContext): string {
  if (d.outcome === "failed") {
    return sentence([`failed${c.failureTitle ? `: ${c.failureTitle.toLowerCase()}` : ""}`, "nothing was saved and no reply was sent"]);
  }
  const actions = d.actions ?? [];
  const parts: string[] = [];

  const info = actions.find((a) => a.type === "PROGRAM_INFO");
  if (info) parts.push(`asked about ${c.programName(info.programId)}`);

  const accepted = d.extracted?.accepted ?? {};
  const saved = ACCEPTED_FIELDS.filter(([k]) => accepted[k] !== undefined).map(([, f]) => f);
  if (saved.length) parts.push(`saved ${theFields(saved)}`);
  if (accepted.programId && !info && !actions.some((a) => a.type === "CREATE_LEAD")) {
    parts.push(`noted interest in ${c.programName(accepted.programId)}`);
  }

  const rejected = d.rejected ?? [];
  if (rejected.length) parts.push(`rejected ${theFields([...new Set(rejected.map((r) => r.field))])}`);

  for (const a of actions) {
    const clause = actionClause(a, c);
    if (clause) parts.push(clause);
  }
  if (d.rulesFired.includes("3a") && d.extracted?.unverified.length) {
    parts.push(`repeated ${theFields(d.extracted.unverified.map((u) => u.field))} back to check`);
  }
  if (parts.length === 0) parts.push("nothing to save or do");
  return sentence(parts);
}

function sentence(parts: string[]): string {
  const s = parts.join(", ");
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}

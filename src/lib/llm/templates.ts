// Template replies, written by code from the decision.
//
// The draft says everything that must be said, with {{slots}} where values
// and ids go. Code fills the slots, so a ticket id or an email in a reply is
// always the real one. The template is the fallback reply, and also the
// draft the reply writer rewords.

import type { Action, Decision } from "../decide/types";
import type { LeadField, PendingQuestion, ProgramRef } from "../validation/types";
import { FIELD_LABELS, describeExperience, formatValue } from "./format";

export type ProgramInfo = ProgramRef & { description: string };

export type ReplyInput = {
  decision: Decision;
  programs: ProgramInfo[];
  leads: { id: string; programId: string }[]; // the contact's leads, any status
  tickets: { id: string; publicId: string; summary: string }[]; // every ticket the actions mention
  createdTicketIds: string[]; // public id per CREATE_TICKET, by issueIndex, after the commit
  previousQuestion: PendingQuestion | null; // repeated by FALLBACK_STAY
};

export type Draft = { text: string; slots: Record<string, string> };

// ─── Words ────────────────────────────────────────────────────────────────────

const ASK_FOR: Record<LeadField, string> = {
  name: "your full name",
  program: "which program you're interested in",
  email: "your email",
  experience: "how many years of work experience you have",
  jobRole: "your current role (or if you're studying)",
};

const WHY: Record<LeadField, string> = {
  name: "We need your full name so the team knows who they're speaking to.",
  program: "We need the program so the right team can reach you.",
  email: "We need your email so the team can send you the program details.",
  experience: "Your experience helps the team suggest the right cohort.",
  jobRole: "Your current role helps the team suggest the right cohort.",
};

const joinAnd = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

// ─── The draft ────────────────────────────────────────────────────────────────

const QUESTIONS = new Set<Action["type"]>(["ASK_MISSING", "ASK_PROGRAM", "ASK_CLARIFY", "ASK_WHICH_TICKET", "FALLBACK_STAY"]);

export function draftReply(input: ReplyInput): Draft {
  const slots: Record<string, string> = {};
  const lines: string[] = [];
  const { decision, programs } = input;
  const programName = (id: string | null | undefined) => programs.find((p) => p.id === id)?.name ?? "that program";
  const leadProgram = (leadId: string) => programName(input.leads.find((l) => l.id === leadId)?.programId);
  let ticketSlots = 0;
  const ticketSlot = (publicId: string | undefined) => {
    const name = `ticket_${++ticketSlots}`;
    slots[name] = publicId ?? "your ticket";
    return `{{${name}}}`;
  };
  const ticketList = (ids: string[]) => {
    slots.ticket_list = ids
      .map((id) => input.tickets.find((t) => t.id === id))
      .filter((t) => t !== undefined)
      .map((t) => `${t.publicId}: ${t.summary}`)
      .join("\n");
    return "{{ticket_list}}";
  };

  // Row 3a: repeat back the unverified values first.
  if (decision.echo.length > 0) {
    slots.echo = decision.echo.map((e) => formatValue(e.field, e.value, programs)).join(", ");
    lines.push("Got it: {{echo}}.");
  }

  // Statements first, questions last, so the reply ends on what we need.
  const ordered = [...decision.actions.filter((a) => !QUESTIONS.has(a.type)), ...decision.actions.filter((a) => QUESTIONS.has(a.type))];

  for (const a of ordered) {
    switch (a.type) {
      case "FALLBACK_STAY":
        lines.push("Sorry, I didn't catch that.", ...repeatQuestion(input.previousQuestion, ticketList));
        break;
      case "ASK_MISSING": {
        for (const r of a.rejected) lines.push(`That ${lower(FIELD_LABELS[r.field])} doesn't look right.`);
        for (const f of a.explain) lines.push(WHY[f]);
        lines.push(`Could you share ${joinAnd(a.fields.map((f) => ASK_FOR[f]))}?`);
        break;
      }
      case "STOP_ASKING":
        lines.push(
          `No problem, I won't ask for ${joinAnd(a.fields.map((f) => ASK_FOR[f]))} again, and I've kept what you shared.`,
          "If you'd like the team to reach out, just send it here any time.",
        );
        break;
      case "ASK_PROGRAM":
        lines.push(`Which program are you interested in: ${joinAnd(a.options.map((id) => programName(id)))}?`);
        break;
      case "CREATE_LEAD":
        slots.recap = recap(a.lead, programs);
        lines.push("Thanks, here's what I have:\n{{recap}}\nThe team will reach out to you soon.");
        break;
      case "UPDATE_LEAD":
        lines.push(`I've updated your ${joinAnd(Object.keys(a.changes).map((k) => lower(changeLabel(k))))}.`);
        break;
      case "ALREADY_LEAD":
        lines.push(`You're already on the list for ${leadProgram(a.leadId)}. The team will reach out to you.`);
        break;
      case "ALREADY_ENROLLED":
        lines.push(`You're already enrolled in ${programName(a.programId)}. If something isn't working, tell me and I'll raise it with the team.`);
        break;
      case "PROGRAM_INFO": {
        const p = programs.find((x) => x.id === a.programId);
        if (p) lines.push(`${p.name}: ${p.description}`);
        break;
      }
      case "MOVE_LEAD":
        lines.push(`Done, I've changed your program to ${programName(a.toProgramId)}.`);
        break;
      case "MERGE_INTO_EXISTING":
        lines.push(`You're already on the list for ${leadProgram(a.intoLeadId)}, so I've kept that one and removed ${leadProgram(a.fromLeadId)}.`);
        break;
      case "ASK_CLARIFY":
        lines.push("Sorry to hear that. Could you tell me a bit more about what's going wrong?");
        break;
      case "CREATE_TICKET": {
        const slot = ticketSlot(input.createdTicketIds[a.issueIndex]);
        lines.push(`I've raised ticket ${slot} for this: ${a.summary}.`);
        lines.push(
          a.verified
            ? "The team will get back to you."
            : "I couldn't find an enrollment for this number, so the team will check that first and get back to you.",
        );
        break;
      }
      case "UPDATE_TICKET":
        lines.push(`I've added this to ticket ${ticketSlot(input.tickets.find((t) => t.id === a.ticketId)?.publicId)}.`);
        break;
      case "ASK_WHICH_TICKET":
        lines.push(`Which ticket is this about?\n${ticketList(a.ticketIds)}`);
        break;
      case "NOT_ENROLLED":
        lines.push("I can't find an enrollment for this number. If you're interested in one of our programs, I can help with that.");
        break;
      case "OPT_OUT":
        lines.push("Okay, we won't contact you again. You can still message us here any time.");
        break;
      case "DECLINE_NUDGE":
        lines.push("Okay, we won't contact you again.");
        break;
      case "ACK_LATER":
        lines.push("No problem. Message us here whenever you're ready.");
        break;
      case "DEFER_TO_TEAM":
        lines.push(
          a.topic === "pricing"
            ? "The team will confirm fees, dates and any offers with you."
            : "The team will help you with that and get back to you.",
        );
        break;
      case "STEER":
        lines.push("I can help with our programs, or with a problem in a course you're enrolled in.");
        // Row 26a: then the question we were waiting on, word for word.
        if (a.reask) lines.push(...repeatQuestion(decision.conversation.pendingQuestion, ticketList));
        break;
      case "TICKET_STATUS":
        lines.push(
          a.ticketIds.length === 0
            ? "You have no open tickets right now."
            : `Your open tickets:\n${ticketList(a.ticketIds)}\nThe team is working on them.`,
        );
        break;
    }
  }
  return { text: lines.join(" ").replace(/ ?\n ?/g, "\n"), slots };
}

function repeatQuestion(q: PendingQuestion | null, ticketList: (ids: string[]) => string): string[] {
  if (!q) return ["Could you say that again?"];
  switch (q.kind) {
    case "fields":
      return [`Could you share ${joinAnd(q.fields.map((f) => ASK_FOR[f]))}?`];
    case "confirm":
      return [`Is your ${lower(FIELD_LABELS[q.field])} ${q.field === "experience" && typeof q.value === "number" ? describeExperience(q.value) : q.value}?`];
    case "clarify":
      return ["Could you tell me a bit more about what's going wrong?"];
    case "which_ticket":
      return [`Which ticket is this about?\n${ticketList(q.ticketIds)}`];
    case "nudge":
      return ["Are you still interested?"];
  }
}

function recap(lead: Extract<Action, { type: "CREATE_LEAD" }>["lead"], programs: ProgramRef[]): string {
  return [
    `${FIELD_LABELS.name}: ${lead.name}`,
    `${FIELD_LABELS.email}: ${lead.email}`,
    `Phone: ${lead.phone}`,
    `${FIELD_LABELS.program}: ${formatValue("program", lead.programId, programs)}`,
    `${FIELD_LABELS.experience}: ${describeExperience(lead.yearsExperience)}`,
    `${FIELD_LABELS.jobRole}: ${lead.jobRole}`,
  ].join("\n");
}

const changeLabel = (key: string) =>
  key === "yearsExperience" ? FIELD_LABELS.experience : key === "jobRole" ? FIELD_LABELS.jobRole : FIELD_LABELS[key as "name" | "email"];

// ─── Slots ────────────────────────────────────────────────────────────────────

export const SLOT = /\{\{([a-z0-9_]+)\}\}/g;

export function fillSlots(text: string, slots: Record<string, string>): string {
  return text.replace(SLOT, (whole, name: string) => slots[name] ?? whole);
}

// The fallback reply: the draft with its slots filled.
export function templateReply(input: ReplyInput): string {
  const draft = draftReply(input);
  return fillSlots(draft.text, draft.slots);
}

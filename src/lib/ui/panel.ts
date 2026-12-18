// What the decision panel shows about this chat as a whole, worked out from
// its decisions: whether each missing lead detail was asked for, and whether
// the chat is about support only. Pure.

import type { Action } from "../decide/types";
import type { LeadField, TicketCategory } from "../validation/types";

export type PanelDecision = {
  intents: string[];
  rulesFired: string[];
  actions: Action[] | null;
  tickets: { issueIndex: number; publicId: string }[];
};

export type FieldState = "not asked yet" | "asked" | "declined";

export function fieldState(field: LeadField, history: PanelDecision[]): FieldState {
  let asked = false;
  for (const d of history) {
    for (const a of d.actions ?? []) {
      // Refused once (row 2a explains why), or twice (row 2a stops asking).
      if (a.type === "ASK_MISSING" && a.explain.includes(field)) return "declined";
      if (a.type === "STOP_ASKING" && a.fields.includes(field) && d.rulesFired.includes("2a")) return "declined";
      asked ||=
        (a.type === "ASK_MISSING" && a.fields.includes(field)) ||
        (field === "program" && (a.type === "ASK_PROGRAM" || a.type === "SUGGEST_PROGRAM")) ||
        (field === "jobRole" && a.type === "EXPLORE");
    }
  }
  return asked ? "asked" : "not asked yet";
}

export type SupportTicket = { publicId: string | null; category: TicketCategory; summary: string; verified: boolean };

const SUPPORT = new Set<Action["type"]>(["ASK_CLARIFY", "CREATE_TICKET", "UPDATE_TICKET", "ASK_WHICH_TICKET", "TICKET_STATUS", "NOT_ENROLLED"]);
const LEAD_INTENTS = ["lead_interest", "program_question", "exploring"];

// The tickets raised in a support-only chat, or null if the chat isn't one
// (it has lead interest, or no support issue at all).
export function supportTickets(history: PanelDecision[]): SupportTicket[] | null {
  const support = history.some((d) => (d.actions ?? []).some((a) => SUPPORT.has(a.type)));
  if (!support || history.some((d) => d.intents.some((i) => LEAD_INTENTS.includes(i)))) return null;
  return history.flatMap((d) =>
    (d.actions ?? []).flatMap((a) =>
      a.type === "CREATE_TICKET"
        ? [{ publicId: d.tickets.find((t) => t.issueIndex === a.issueIndex)?.publicId ?? null, category: a.category, summary: a.summary, verified: a.verified }]
        : [],
    ),
  );
}

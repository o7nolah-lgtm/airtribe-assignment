// The toast when a lead or ticket is created. Built only from decisions the
// server returned, which were read after their transaction committed, and
// only for ones this screen hasn't seen yet: opening an old chat says nothing.

import type { Action } from "../decide/types";

export type NoticeDecision = {
  id: string;
  actions: Action[] | null;
  outcome: "applied" | "no_change" | "failed";
  tickets: { issueIndex: number; publicId: string }[];
};

export type Notice = { id: string; text: string };

export function createdNotices(seen: Set<string>, decisions: NoticeDecision[], programName: (id: string) => string): Notice[] {
  const out: Notice[] = [];
  for (const d of decisions) {
    if (seen.has(d.id) || d.outcome !== "applied") continue;
    (d.actions ?? []).forEach((a, i) => {
      if (a.type === "CREATE_LEAD") out.push({ id: `${d.id}:${i}`, text: `Lead created · ${programName(a.lead.programId)}` });
      if (a.type === "CREATE_TICKET") {
        // The id comes from the saved ticket, never from the action.
        const publicId = d.tickets.find((t) => t.issueIndex === a.issueIndex)?.publicId;
        out.push({ id: `${d.id}:${i}`, text: publicId ? `Ticket ${publicId} created` : "Ticket created" });
      }
    });
  }
  return out;
}

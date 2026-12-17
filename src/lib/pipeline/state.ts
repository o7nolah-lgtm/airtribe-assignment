// Reads everything decide() and the extractor need about one conversation.
// Plain reads: inside the turn's transaction they run after the locks, so
// they see the latest committed state.

import { and, asc, desc, eq, inArray, lt } from "drizzle-orm";
import type { Db } from "@/db/client";
import { contacts, conversations, enrollments, leads, messages, nudges, programs, tickets } from "@/db/schema";
import type { ContactState, ConversationState, LeadRow, TicketRow } from "../decide/types";
import type { ProgramInfo } from "../llm/templates";
import type { PendingQuestion } from "../validation/types";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Q = Db | Tx;

export type TurnState = {
  contact: ContactState;
  conversation: ConversationState;
  programs: ProgramInfo[];
};

export async function loadState(q: Q, conversationId: string): Promise<TurnState> {
  const [conv] = await q.select().from(conversations).where(eq(conversations.id, conversationId));
  if (!conv) throw new Error(`No conversation ${conversationId}`);
  const [c] = await q.select().from(contacts).where(eq(contacts.id, conv.contactId));
  if (!c) throw new Error(`No contact for conversation ${conversationId}`);

  // One after another: inside a transaction they share one connection.
  const programRows = await q.select().from(programs).orderBy(asc(programs.name));
  const enrollmentRows = await q.select().from(enrollments).where(eq(enrollments.contactId, c.id));
  const leadRows = await q.select().from(leads).where(eq(leads.contactId, c.id)).orderBy(asc(leads.createdAt));
  const ticketRows = await q.select().from(tickets).where(and(eq(tickets.contactId, c.id), eq(tickets.status, "open"))).orderBy(asc(tickets.createdAt));
  const nudgeRows = await q.select().from(nudges).where(and(eq(nudges.contactId, c.id), eq(nudges.outcome, "pending")));
  const nudge = nudgeRows[0];

  return {
    programs: programRows.map((p) => ({ id: p.id, slug: p.slug, name: p.name, active: p.active, description: p.description, audience: p.audience, curriculum: p.curriculum, format: p.format })),
    conversation: {
      id: conv.id,
      activeFlow: conv.activeFlow,
      pendingQuestion: (conv.pendingQuestion as PendingQuestion | null) ?? null,
      focusLeadId: conv.focusLeadId,
      refusals: conv.refusals,
    },
    contact: {
      id: c.id,
      phone: c.phone,
      name: c.name,
      email: c.email,
      yearsExperience: c.yearsExperience,
      jobRole: c.jobRole,
      interestedProgramId: c.interestedProgramId,
      notInterested: c.notInterestedAt !== null,
      enrollments: enrollmentRows.map((e) => ({ programId: e.programId, cohort: e.cohort })),
      leads: leadRows.map(toLeadRow),
      openTickets: ticketRows.map(toTicketRow),
      pendingNudge: nudge ? { id: nudge.id, conversationId: nudge.conversationId } : null,
    },
  };
}

export const toLeadRow = (l: typeof leads.$inferSelect): LeadRow => ({
  id: l.id,
  programId: l.programId,
  status: l.status,
  name: l.fullName,
  email: l.email,
  phone: l.phone,
  yearsExperience: l.yearsExperience,
  jobRole: l.jobRole,
});

export const toTicketRow = (t: typeof tickets.$inferSelect): TicketRow => ({
  id: t.id,
  publicId: t.publicId,
  conversationId: t.conversationId,
  category: t.category,
  summary: t.summary,
});

// The chat before the batch, oldest first, for the extractor's context.
export async function recentChat(q: Q, conversationId: string, beforeMessageId: number, limit = 6) {
  const rows = await q
    .select({ role: messages.role, body: messages.body })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), lt(messages.id, beforeMessageId), inArray(messages.status, ["processed", "template", "final"])))
    .orderBy(desc(messages.id))
    .limit(limit);
  return rows.reverse().map((r) => ({ role: r.role, text: r.body }));
}

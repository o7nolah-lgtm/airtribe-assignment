// Reads everything decide() and the extractor need about one conversation.
// Plain reads: inside the turn's transaction they run after the locks, so
// they see the latest committed state.

import { and, asc, desc, eq, inArray, lt, ne, sql } from "drizzle-orm";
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
  // Every ticket of the contact, open or not, for the reply's ticket lists.
  allTickets: { id: string; publicId: string; summary: string }[];
};

type Rows = {
  conv: typeof conversations.$inferSelect;
  contact: typeof contacts.$inferSelect;
  programs: (typeof programs.$inferSelect)[];
  enrollments: (typeof enrollments.$inferSelect)[];
  leads: (typeof leads.$inferSelect)[];
  tickets: (typeof tickets.$inferSelect)[];
  nudges: (typeof nudges.$inferSelect)[];
};

// Outside a transaction: one round of reads, all at once. The contact's rows
// are found through the conversation in the same statement.
export async function loadState(db: Db, conversationId: string): Promise<TurnState> {
  const contactId = sql`(SELECT contact_id FROM conversations WHERE id = ${conversationId})`;
  const [[row], programRows, enrollmentRows, leadRows, ticketRows, nudgeRows] = await Promise.all([
    db.select({ conv: conversations, contact: contacts }).from(conversations).innerJoin(contacts, eq(contacts.id, conversations.contactId)).where(eq(conversations.id, conversationId)),
    db.select().from(programs).orderBy(asc(programs.name)),
    db.select().from(enrollments).where(eq(enrollments.contactId, contactId)),
    db.select().from(leads).where(eq(leads.contactId, contactId)).orderBy(asc(leads.createdAt)),
    db.select().from(tickets).where(eq(tickets.contactId, contactId)).orderBy(asc(tickets.createdAt)),
    db.select().from(nudges).where(and(eq(nudges.contactId, contactId), eq(nudges.outcome, "pending"))),
  ]);
  if (!row) throw new Error(`No conversation ${conversationId}`);
  return assemble({ ...row, programs: programRows, enrollments: enrollmentRows, leads: leadRows, tickets: ticketRows, nudges: nudgeRows });
}

// Inside the turn's transaction, after the conversation is locked (the
// fence returned its row): lock the contact while reading it, then the rest.
// One after another: a transaction has one connection.
export async function loadLockedState(tx: Tx, conv: typeof conversations.$inferSelect): Promise<TurnState> {
  const [contact] = await tx.select().from(contacts).where(eq(contacts.id, conv.contactId)).for("no key update");
  if (!contact) throw new Error(`No contact for conversation ${conv.id}`);
  const programRows = await tx.select().from(programs).orderBy(asc(programs.name));
  const enrollmentRows = await tx.select().from(enrollments).where(eq(enrollments.contactId, contact.id));
  const leadRows = await tx.select().from(leads).where(eq(leads.contactId, contact.id)).orderBy(asc(leads.createdAt));
  const ticketRows = await tx.select().from(tickets).where(eq(tickets.contactId, contact.id)).orderBy(asc(tickets.createdAt));
  const nudgeRows = await tx.select().from(nudges).where(and(eq(nudges.contactId, contact.id), eq(nudges.outcome, "pending")));
  return assemble({ conv, contact, programs: programRows, enrollments: enrollmentRows, leads: leadRows, tickets: ticketRows, nudges: nudgeRows });
}

function assemble(r: Rows): TurnState {
  const { conv, contact: c } = r;
  const nudge = r.nudges[0];
  return {
    programs: r.programs.map((p) => ({ id: p.id, slug: p.slug, name: p.name, active: p.active, description: p.description, audience: p.audience, curriculum: p.curriculum, format: p.format })),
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
      enrollments: r.enrollments.map((e) => ({ programId: e.programId, cohort: e.cohort })),
      leads: r.leads.map(toLeadRow),
      openTickets: r.tickets.filter((t) => t.status === "open").map(toTicketRow),
      pendingNudge: nudge ? { id: nudge.id, conversationId: nudge.conversationId } : null,
    },
    allTickets: r.tickets.map((t) => ({ id: t.id, publicId: t.publicId, summary: t.summary })),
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

// The chat before the batch, oldest first: the reply writer gets all of it,
// the extractor the last 6 (RECENT_LIMIT in its prompt).
export const RECENT_MESSAGES = 12;
export async function recentChat(q: Q, conversationId: string, beforeMessageId: number, limit = RECENT_MESSAGES) {
  const rows = await q
    .select({ role: messages.role, body: messages.body })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), lt(messages.id, beforeMessageId), inArray(messages.status, ["processed", "template", "final"])))
    .orderBy(desc(messages.id))
    .limit(limit);
  return rows.reverse().map((r) => ({ role: r.role, text: r.body }));
}

// The last few messages of this contact's earlier conversations, oldest
// first. Found through this conversation, so it runs with the other reads.
export const EARLIER_MESSAGES = 4;
export async function earlierChat(db: Db, conversationId: string) {
  const rows = await db
    .select({ role: messages.role, body: messages.body })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(
      and(
        eq(conversations.contactId, sql`(SELECT contact_id FROM conversations WHERE id = ${conversationId})`),
        ne(messages.conversationId, conversationId),
        inArray(messages.status, ["processed", "template", "final"]),
      ),
    )
    .orderBy(desc(messages.id))
    .limit(EARLIER_MESSAGES);
  return rows.reverse().map((r) => ({ role: r.role, text: r.body }));
}

// The earlier chat is context only while this one is new: nothing from the
// person here yet.
export function earlierContext<T>(recent: { role: "user" | "bot" }[], earlier: T[]): T[] {
  return recent.some((m) => m.role === "user") ? [] : earlier;
}

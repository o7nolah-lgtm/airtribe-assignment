// Writes one Decision, inside the turn's transaction. Business rules are all
// in decide(); this file only saves what it decided.

import { and, eq, sql } from "drizzle-orm";
import { contacts, conversations, leads, nudges, tickets } from "@/db/schema";
import type { Decision, PersonDetails } from "../decide/types";
import type { LeadField } from "../validation/types";
import type { Tx } from "./state";

// Another turn created this contact's lead for the program first. The
// contact lock makes this unlikely; if it happens, the turn is retried once
// and decide() then sees the lead (PLAN.md §4).
export class LeadConflict extends Error {
  constructor() {
    super("A lead for this contact and program already exists");
    this.name = "LeadConflict";
  }
}

export type Applied = {
  changed: boolean; //            anything saved besides the conversation's own state
  createdTicketIds: string[]; //  public id per CREATE_TICKET, by issue index
};

const leadColumns = (d: PersonDetails) => ({
  ...(d.name !== undefined && { fullName: d.name }),
  ...(d.email !== undefined && { email: d.email }),
  ...(d.yearsExperience !== undefined && { yearsExperience: d.yearsExperience }),
  ...(d.jobRole !== undefined && { jobRole: d.jobRole }),
});

const CLEAR: Record<LeadField, Partial<typeof contacts.$inferInsert>> = {
  name: { name: null },
  email: { email: null },
  experience: { yearsExperience: null },
  jobRole: { jobRole: null },
  program: { interestedProgramId: null },
};

export async function applyDecision(
  tx: Tx,
  ctx: { conversationId: string; contactId: string; decisionId: string },
  decision: Decision,
): Promise<Applied> {
  let changed = false;
  const createdTicketIds: string[] = [];
  let newLeadId: string | null = null;

  // The contact: details from this turn, cleared fields, interest, opt-out.
  const c = decision.contact;
  const contactSet: Partial<typeof contacts.$inferInsert> = {
    ...(c.set.name !== undefined && { name: c.set.name }),
    ...(c.set.email !== undefined && { email: c.set.email }),
    ...(c.set.yearsExperience !== undefined && { yearsExperience: c.set.yearsExperience }),
    ...(c.set.jobRole !== undefined && { jobRole: c.set.jobRole }),
    ...Object.assign({}, ...c.clear.map((f) => CLEAR[f])),
    ...(c.interestedProgramId !== null && { interestedProgramId: c.interestedProgramId }),
    ...(c.optOut && { notInterestedAt: sql`coalesce(${contacts.notInterestedAt}, now())` }),
  };
  if (Object.keys(contactSet).length > 0) {
    await tx.update(contacts).set(contactSet).where(eq(contacts.id, ctx.contactId));
    changed = true;
  }

  if (decision.nudge) {
    await tx
      .update(nudges)
      .set({ outcome: decision.nudge.outcome, answeredAt: sql`now()` })
      .where(and(eq(nudges.id, decision.nudge.id), eq(nudges.outcome, "pending")));
    changed = true;
  }

  for (const a of decision.actions) {
    switch (a.type) {
      case "CREATE_LEAD": {
        const values = {
          programId: a.lead.programId,
          fullName: a.lead.name,
          email: a.lead.email,
          phone: a.lead.phone,
          yearsExperience: a.lead.yearsExperience,
          jobRole: a.lead.jobRole,
          conversationId: ctx.conversationId,
        };
        if (a.reactivateLeadId) {
          await tx.update(leads).set({ ...values, status: "active" }).where(eq(leads.id, a.reactivateLeadId));
          newLeadId = a.reactivateLeadId;
        } else {
          const rows = await tx
            .insert(leads)
            .values({ ...values, contactId: ctx.contactId })
            .onConflictDoNothing({ target: [leads.contactId, leads.programId] })
            .returning({ id: leads.id });
          if (rows.length === 0) throw new LeadConflict();
          newLeadId = rows[0]!.id;
        }
        changed = true;
        break;
      }
      case "UPDATE_LEAD": {
        const set = leadColumns(a.changes);
        if (Object.keys(set).length > 0) {
          await tx.update(leads).set(set).where(and(eq(leads.id, a.leadId), eq(leads.contactId, ctx.contactId)));
          changed = true;
        }
        break;
      }
      case "MOVE_LEAD": {
        if (a.reactivateLeadId) {
          // The target program has a withdrawn lead: bring it back with this
          // lead's details, and withdraw this one (one lead per program).
          const [from] = await tx.select().from(leads).where(eq(leads.id, a.leadId));
          if (!from) break;
          await tx.update(leads).set({ status: "withdrawn" }).where(eq(leads.id, a.leadId));
          await tx
            .update(leads)
            .set({ status: "active", fullName: from.fullName, email: from.email, phone: from.phone, yearsExperience: from.yearsExperience, jobRole: from.jobRole, ...leadColumns(a.changes) })
            .where(eq(leads.id, a.reactivateLeadId));
        } else {
          await tx.update(leads).set({ programId: a.toProgramId, ...leadColumns(a.changes) }).where(eq(leads.id, a.leadId));
        }
        changed = true;
        break;
      }
      case "MERGE_INTO_EXISTING": {
        await tx.update(leads).set({ status: "withdrawn" }).where(eq(leads.id, a.fromLeadId));
        const set = leadColumns(a.changes);
        if (Object.keys(set).length > 0) await tx.update(leads).set(set).where(eq(leads.id, a.intoLeadId));
        changed = true;
        break;
      }
      case "CREATE_TICKET": {
        const [row] = await tx
          .insert(tickets)
          .values({
            contactId: ctx.contactId,
            conversationId: ctx.conversationId,
            decisionId: ctx.decisionId,
            issueIndex: a.issueIndex,
            category: a.category,
            summary: a.summary,
            details: a.details,
            verified: a.verified,
            claimsPaid: a.claimsPaid,
            programId: a.programId,
            cohort: a.cohort,
          })
          .returning({ publicId: tickets.publicId });
        createdTicketIds[a.issueIndex] = row!.publicId;
        changed = true;
        break;
      }
      case "UPDATE_TICKET": {
        // decide() checked it is in this conversation; the WHERE checks again.
        await tx
          .update(tickets)
          .set({ details: sql`${tickets.details} || E'\\n' || ${a.details}` })
          .where(and(eq(tickets.id, a.ticketId), eq(tickets.conversationId, ctx.conversationId)));
        changed = true;
        break;
      }
      default:
        break; // the rest only shape the reply
    }
  }

  // The conversation: flow, question, focus lead, refusals.
  const conv = decision.conversation;
  const focusLeadId = "newLead" in conv.focus ? newLeadId : conv.focus.leadId;
  await tx
    .update(conversations)
    .set({
      activeFlow: conv.activeFlow,
      pendingQuestion: conv.pendingQuestion,
      focusLeadId,
      refusals: conv.refusals,
      lastMessageAt: sql`now()`,
    })
    .where(eq(conversations.id, ctx.conversationId));

  return { changed, createdTicketIds };
}

// Leads, tickets and contacts, newest first, for their screens and the
// "Who do you want to chat as?" picker.

import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { contacts, enrollments, leads, nudges, programs, tickets } from "@/db/schema";
import { canNudge } from "../nudge/nudge";
import type { ApiDeps } from "./deps";
import { json, parse, queryObject } from "./http";

const page = {
  limit: z.coerce.number("limit must be a number").int("limit must be a whole number").min(1, "limit must be 1 to 200").max(200, "limit must be 1 to 200").default(100),
  offset: z.coerce.number("offset must be a number").int("offset must be a whole number").min(0, "offset can't be negative").default(0),
};

const leadsQuery = z.object({ status: z.enum(["active", "withdrawn"], "status must be active or withdrawn").optional(), ...page }).strict();
const ticketsQuery = z.object({ status: z.enum(["open", "resolved"], "status must be open or resolved").optional(), ...page }).strict();

// Withdrawn leads are listed too (with their status) unless filtered out.
export async function listLeads(req: Request, deps: ApiDeps): Promise<Response> {
  const q = parse(leadsQuery, queryObject(req), "query");
  const rows = await deps.db
    .select({
      id: leads.id, status: leads.status, fullName: leads.fullName, email: leads.email, phone: leads.phone,
      yearsExperience: leads.yearsExperience, jobRole: leads.jobRole,
      programId: leads.programId, programName: programs.name,
      contactId: leads.contactId, conversationId: leads.conversationId, createdAt: leads.createdAt, updatedAt: leads.updatedAt,
    })
    .from(leads)
    .innerJoin(programs, eq(programs.id, leads.programId))
    .where(q.status ? eq(leads.status, q.status) : undefined)
    .orderBy(desc(leads.createdAt), desc(leads.id))
    .limit(q.limit)
    .offset(q.offset);
  return json({ leads: rows, limit: q.limit, offset: q.offset });
}

export async function listTickets(req: Request, deps: ApiDeps): Promise<Response> {
  const q = parse(ticketsQuery, queryObject(req), "query");
  const rows = await deps.db
    .select({
      id: tickets.id, publicId: tickets.publicId, status: tickets.status, category: tickets.category,
      summary: tickets.summary, details: tickets.details, verified: tickets.verified, claimsPaid: tickets.claimsPaid,
      programId: tickets.programId, programName: programs.name, cohort: tickets.cohort,
      contactId: tickets.contactId, contactName: contacts.name, phone: contacts.phone,
      conversationId: tickets.conversationId, createdAt: tickets.createdAt, updatedAt: tickets.updatedAt,
    })
    .from(tickets)
    .innerJoin(contacts, eq(contacts.id, tickets.contactId))
    .leftJoin(programs, eq(programs.id, tickets.programId))
    .where(q.status ? eq(tickets.status, q.status) : undefined)
    .orderBy(desc(tickets.createdAt), desc(tickets.id))
    .limit(q.limit)
    .offset(q.offset);
  return json({ tickets: rows, limit: q.limit, offset: q.offset });
}

const contactsQuery = z.object({ ...page }).strict();

// People, most recently active first, with what the picker says about them:
// enrollments, the program they asked about, leads, and whether they opted out.
export async function listContacts(req: Request, deps: ApiDeps): Promise<Response> {
  const q = parse(contactsQuery, queryObject(req), "query");
  const rows = await deps.db
    .select({
      id: contacts.id, name: contacts.name, phone: contacts.phone, notInterestedAt: contacts.notInterestedAt,
      interestedProgramId: contacts.interestedProgramId, interestedProgramName: programs.name, updatedAt: contacts.updatedAt,
    })
    .from(contacts)
    .leftJoin(programs, eq(programs.id, contacts.interestedProgramId))
    .orderBy(desc(contacts.updatedAt), desc(contacts.id))
    .limit(q.limit)
    .offset(q.offset);
  const ids = rows.map((r) => r.id);
  const enrolled = ids.length
    ? await deps.db
        .select({ contactId: enrollments.contactId, programId: enrollments.programId, programName: programs.name, cohort: enrollments.cohort })
        .from(enrollments)
        .innerJoin(programs, eq(programs.id, enrollments.programId))
        .where(inArray(enrollments.contactId, ids))
        .orderBy(asc(programs.name))
    : [];
  const theirLeads = ids.length
    ? await deps.db
        .select({ contactId: leads.contactId, programId: leads.programId, programName: programs.name, status: leads.status })
        .from(leads)
        .innerJoin(programs, eq(programs.id, leads.programId))
        .where(inArray(leads.contactId, ids))
    : [];
  const pending = ids.length
    ? await deps.db
        .select({ contactId: nudges.contactId })
        .from(nudges)
        .where(and(inArray(nudges.contactId, ids), eq(nudges.outcome, "pending")))
    : [];
  return json({
    contacts: rows.map((r) => ({
      id: r.id,
      name: r.name,
      phone: r.phone,
      notInterested: r.notInterestedAt !== null,
      // Shown on the Contacts screen; the send checks it again.
      nudge: canNudge({
        notInterested: r.notInterestedAt !== null,
        interestedProgramId: r.interestedProgramId,
        enrolledProgramIds: enrolled.filter((e) => e.contactId === r.id).map((e) => e.programId),
        activeLeadProgramIds: theirLeads.filter((l) => l.contactId === r.id && l.status === "active").map((l) => l.programId),
        pendingNudge: pending.some((n) => n.contactId === r.id),
      }),
      interestedProgram: r.interestedProgramId ? { id: r.interestedProgramId, name: r.interestedProgramName ?? "" } : null,
      enrollments: enrolled.filter((e) => e.contactId === r.id).map(({ programName, cohort }) => ({ programName, cohort })),
      leads: theirLeads.filter((l) => l.contactId === r.id).map(({ programName, status }) => ({ programName, status })),
    })),
    limit: q.limit,
    offset: q.offset,
  });
}

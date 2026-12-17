// Leads and tickets, newest first, for their screens.

import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { contacts, leads, programs, tickets } from "@/db/schema";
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

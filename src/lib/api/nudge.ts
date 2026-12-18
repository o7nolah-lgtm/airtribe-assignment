// "Send nudge": a template message in a new conversation. canNudge() is
// checked here, under the contact's lock, whatever the screen showed.

import { and, eq, sql } from "drizzle-orm";
import { contacts, conversations, enrollments, leads, messages, nudges, programs } from "@/db/schema";
import { canNudge, NUDGE_BLOCK_WORDS, nudgeText } from "../nudge/nudge";
import type { ApiDeps } from "./deps";
import { ApiError, json, parse, uuidParam } from "./http";

export async function sendNudge(contactId: string, deps: ApiDeps): Promise<Response> {
  const id = parse(uuidParam("id"), contactId, "path");
  const conversationId = await deps.db.transaction(async (tx) => {
    const [c] = await tx.select().from(contacts).where(eq(contacts.id, id)).for("no key update");
    if (!c) throw new ApiError(404, "not_found", "No contact with that id.");
    const enrolled = await tx.select({ programId: enrollments.programId }).from(enrollments).where(eq(enrollments.contactId, id));
    const active = await tx.select({ programId: leads.programId }).from(leads).where(and(eq(leads.contactId, id), eq(leads.status, "active")));
    const pending = await tx.select({ id: nudges.id }).from(nudges).where(and(eq(nudges.contactId, id), eq(nudges.outcome, "pending")));
    const allowed = canNudge({
      notInterested: c.notInterestedAt !== null,
      interestedProgramId: c.interestedProgramId,
      enrolledProgramIds: enrolled.map((e) => e.programId),
      activeLeadProgramIds: active.map((l) => l.programId),
      pendingNudge: pending.length > 0,
    });
    if (!allowed.ok) throw new ApiError(409, allowed.reason, `Can't nudge: ${NUDGE_BLOCK_WORDS[allowed.reason].toLowerCase()}.`);

    const [program] = c.interestedProgramId ? await tx.select({ name: programs.name }).from(programs).where(eq(programs.id, c.interestedProgramId)) : [];
    const text = nudgeText(c.name, program?.name ?? null);
    const [conv] = await tx
      .insert(conversations)
      .values({ contactId: id, origin: "nudge", pendingQuestion: { kind: "nudge", text }, lastMessageAt: sql`now()` })
      .returning({ id: conversations.id });
    const [msg] = await tx.insert(messages).values({ conversationId: conv!.id, role: "bot", body: text, status: "final" }).returning({ id: messages.id });
    await tx.insert(nudges).values({ contactId: id, programId: c.interestedProgramId, conversationId: conv!.id, messageId: msg!.id });
    return conv!.id;
  });
  return json({ conversationId }, 201);
}

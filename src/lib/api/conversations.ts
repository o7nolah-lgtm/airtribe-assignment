// Chat API handlers: open a chat by phone, send a message, poll a
// conversation, list its decisions. The route files only call these.

import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { botDecisions, contacts, conversations, decisionMessages, enrollments, leads, messages, programs, tickets } from "@/db/schema";
import type { ContactView } from "../ui/lead-progress";
import { userMessage, type LlmErrorKind } from "../llm/errors";
import { logLlm } from "../llm/log";
import { redact } from "../llm/redact";
import { readLlmSettings } from "../llm/settings";
import { validatePhone } from "../validation/fields";
import { drain, submitMessage } from "../pipeline/pipeline";
import type { ApiDeps } from "./deps";
import { ApiError, json, llmSettingsError, parse, queryObject, readJson, uuidParam } from "./http";

export const MAX_MESSAGE_CHARS = 2_000;

// ─── Open a chat by phone ─────────────────────────────────────────────────────

const openSchema = z
  .object({ phone: z.string("phone must be text").max(32, "phone is too long").optional(), newVisitor: z.literal(true, "newVisitor must be true").optional() })
  .strict()
  .refine((b) => (b.phone === undefined) !== (b.newVisitor === undefined), "Send a phone, or newVisitor: true (not both).");

// New visitors get demo numbers: the seeded people's range, +91 99900 00001
// and up. Each gets the first free one from 00016, so a number someone typed
// near the top of the range doesn't use the rest up.
const DEMO_PREFIX = "+9199900";
const DEMO_DIGITS = 5;
const FIRST_VISITOR = 16; // 00001 to 00015 are the seeded people

// Finds or creates the contact for this phone (or a new visitor) and starts
// a new conversation. Also returns the contact's earlier conversations,
// newest first.
export async function openChat(req: Request, deps: ApiDeps): Promise<Response> {
  const body = await readJson(req, openSchema);
  const { db } = deps;
  let contact: { id: string; phone: string; name: string | null } | undefined;
  if (body.newVisitor) {
    contact = await newVisitor(deps);
  } else {
    const phone = validatePhone(body.phone!);
    if (!phone.ok) throw new ApiError(400, "invalid_phone", "That isn't a valid phone number. Include the country code, or use a 10-digit Indian number.");
    [contact] = await db
      .insert(contacts)
      .values({ phone: phone.value })
      .onConflictDoUpdate({ target: contacts.phone, set: { updatedAt: sql`now()` } })
      .returning({ id: contacts.id, phone: contacts.phone, name: contacts.name });
  }
  const [conv] = await db.insert(conversations).values({ contactId: contact!.id }).returning({ id: conversations.id, createdAt: conversations.createdAt });
  const previous = await db
    .select({ id: conversations.id, origin: conversations.origin, createdAt: conversations.createdAt, lastMessageAt: conversations.lastMessageAt })
    .from(conversations)
    .where(and(eq(conversations.contactId, contact!.id), sql`${conversations.id} <> ${conv!.id}`))
    .orderBy(desc(conversations.createdAt))
    .limit(50);
  return json({ conversation: { id: conv!.id, createdAt: conv!.createdAt }, contact: contact!, previous }, 201);
}

// The first free demo number from FIRST_VISITOR. Two at once
// may pick the same one: the unique phone lets one through, the other tries
// the next.
async function newVisitor(deps: ApiDeps) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const r = await deps.db.execute<{ next: number | null }>(sql`
      SELECT min(n)::int AS next FROM generate_series(${FIRST_VISITOR}::int, ${10 ** DEMO_DIGITS - 1}::int) AS n
      WHERE NOT EXISTS (SELECT 1 FROM contacts WHERE phone = ${DEMO_PREFIX} || lpad(n::text, ${DEMO_DIGITS}::int, '0'))`);
    const next = r.rows[0]?.next;
    if (!next) throw new ApiError(503, "demo_numbers_used_up", "No demo numbers are left for new visitors.");
    const [made] = await deps.db
      .insert(contacts)
      .values({ phone: `${DEMO_PREFIX}${String(next).padStart(DEMO_DIGITS, "0")}` })
      .onConflictDoNothing({ target: contacts.phone })
      .returning({ id: contacts.id, phone: contacts.phone, name: contacts.name });
    if (made) return made;
  }
  throw new ApiError(503, "busy", "Couldn't pick a number for the new visitor. Try again.");
}

// ─── Send a message ───────────────────────────────────────────────────────────

const sendSchema = z
  .object({
    clientMessageId: z.string("clientMessageId is required").uuid("clientMessageId must be a UUID"),
    body: z
      .string("body is required")
      .max(MAX_MESSAGE_CHARS, `body is over ${MAX_MESSAGE_CHARS} characters`)
      .refine((s) => s.trim().length > 0, "body is empty")
      // Postgres text can't hold it; it would fail the insert.
      .refine((s) => !s.includes("\u0000"), "body contains a null character"),
  })
  .strict();

// Saves the message and, if no one else is working on this conversation,
// handles it. 200: handled (the reply is in `reply`), or failed with a key
// error (no reply; `error` says what to fix). 202: queued behind another
// worker; poll for the reply. Sending the same clientMessageId again is
// safe: a failed message is retried, anything else returns its state.
export async function sendMessage(req: Request, rawId: string, deps: ApiDeps): Promise<Response> {
  const conversationId = parse(uuidParam("conversation id"), rawId, "path");
  const llm = readLlmSettings(req.headers);
  if (!llm.ok) throw llmSettingsError(llm.error);
  const input = await readJson(req, sendSchema);
  await mustExist(deps, conversationId);

  // A key pasted into the chat (this one, or any key-shaped string) is
  // redacted before the message is saved, so no row or prompt ever holds it.
  const body = redact(input.body, llm.settings.key);
  // A retry must be the same message. Different text under a used id is a
  // client bug: say so rather than drop the new text.
  const [used] = await deps.db
    .select({ id: messages.id, body: messages.body })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.clientMessageId, input.clientMessageId)));
  if (used && used.body !== body) {
    throw new ApiError(409, "client_message_id_reused", "That clientMessageId was already used for a different message. Use a new one.", { messageId: used.id });
  }
  const r = await submitMessage({ ...deps, settings: llm.settings }, { conversationId, clientMessageId: input.clientMessageId, body });
  if (r.status === "failed") {
    const kind = (await failureKinds(deps, [r.messageId])).get(r.messageId) ?? "upstream";
    return json({ messageId: r.messageId, status: "failed", error: { kind, ui: userMessage(kind, llm.settings.model) } });
  }
  if (r.status === "queued") return json({ messageId: r.messageId, status: "queued" }, 202);
  return json({ messageId: r.messageId, status: "done", reply: await replyTo(deps, r.messageId) });
}

// ─── Poll ─────────────────────────────────────────────────────────────────────

const pollSchema = z
  .object({ after: z.coerce.number("after must be a message id").int("after must be a whole number").min(0, "after can't be negative").optional() })
  .strict();

// What the polling backstop did: ran the waiting messages, left them to a
// live lease (busy), had nothing to do, died, or had no usable key (the
// key error kind).
export type Backstop = "ran" | "busy" | "nothing_pending" | "crashed" | LlmErrorKind;

// The conversation's messages (after `after`, if given) and whether someone
// is working on it. Polling backstop (PLAN.md §4): if messages are waiting
// and no live lease holds the conversation (its worker died, or never
// started), this request handles them with the poller's key. Without a
// usable key it only reads. Failed messages wait for the user's retry.
export async function pollConversation(req: Request, rawId: string, deps: ApiDeps): Promise<Response> {
  const conversationId = parse(uuidParam("conversation id"), rawId, "path");
  const { after } = parse(pollSchema, queryObject(req), "query");
  await mustExist(deps, conversationId);
  const backstop = await runBackstop(req, conversationId, deps);

  const rows = await deps.db
    .select({ id: messages.id, role: messages.role, body: messages.body, status: messages.status, clientMessageId: messages.clientMessageId, decisionId: messages.decisionId, createdAt: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), after === undefined ? undefined : gt(messages.id, after)))
    .orderBy(asc(messages.id));
  const failed = await failureKinds(deps, rows.filter((m) => m.status === "failed").map((m) => m.id));
  const now = await leaseState(deps, conversationId);
  const [conv] = await deps.db
    .select({ id: conversations.id, contactId: conversations.contactId, origin: conversations.origin, activeFlow: conversations.activeFlow, refusals: conversations.refusals })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  // This chat's tickets, for the ticket card in the decision panel.
  const theirTickets = await deps.db
    .select({ publicId: tickets.publicId, category: tickets.category, status: tickets.status, summary: tickets.summary, verified: tickets.verified })
    .from(tickets)
    .where(eq(tickets.conversationId, conversationId))
    .orderBy(asc(tickets.createdAt), asc(tickets.publicId));
  return json({
    conversation: conv,
    tickets: theirTickets,
    contact: await contactView(deps, conv!.contactId),
    processing: now.busy,
    pending: now.pending,
    backstop,
    messages: rows.map((m) => {
      const kind = failed.get(m.id);
      return kind ? { ...m, error: { kind, ui: userMessage(kind) } } : m;
    }),
  });
}

async function runBackstop(req: Request, conversationId: string, deps: ApiDeps): Promise<Backstop> {
  const state = await leaseState(deps, conversationId);
  if (!state.pending) return "nothing_pending";
  if (state.busy) return "busy";
  const llm = readLlmSettings(req.headers);
  if (!llm.ok) return llm.error.kind;
  try {
    // drain() takes the lease itself; if another poll got there first, it's busy.
    return (await drain({ ...deps, settings: llm.settings }, conversationId)) === "busy" ? "busy" : "ran";
  } catch (err) {
    // Like any worker that dies: its lease runs out and a later poll retries.
    logLlm("error", "poll_backstop_crashed", { conversationId, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) }, [llm.settings.key]);
    return "crashed";
  }
}

// ─── Decisions ────────────────────────────────────────────────────────────────

// Every decision in the conversation, oldest first, with the messages it
// tried (handled or not) and the reply it wrote, for the decision panel.
export async function listDecisions(_req: Request, rawId: string, deps: ApiDeps): Promise<Response> {
  const conversationId = parse(uuidParam("conversation id"), rawId, "path");
  await mustExist(deps, conversationId);
  const rows = await deps.db.select().from(botDecisions).where(eq(botDecisions.conversationId, conversationId)).orderBy(asc(botDecisions.createdAt));
  const ids = rows.map((d) => d.id);
  const links = ids.length
    ? await deps.db.select().from(decisionMessages).where(inArray(decisionMessages.decisionId, ids))
    : [];
  const replies = ids.length
    ? await deps.db.select({ id: messages.id, decisionId: messages.decisionId }).from(messages).where(inArray(messages.decisionId, ids))
    : [];
  const made = ids.length
    ? await deps.db.select({ decisionId: tickets.decisionId, issueIndex: tickets.issueIndex, publicId: tickets.publicId }).from(tickets).where(inArray(tickets.decisionId, ids))
    : [];
  return json({
    decisions: rows.map((d) => ({
      ...d,
      messages: links.filter((l) => l.decisionId === d.id).map((l) => ({ messageId: l.messageId, handled: l.handled })),
      replyMessageId: replies.find((r) => r.decisionId === d.id)?.id ?? null,
      // Tickets this turn created, so the panel can name them.
      tickets: made.filter((t) => t.decisionId === d.id).map((t) => ({ issueIndex: t.issueIndex, publicId: t.publicId })),
    })),
    // Every program, so the panel can name the ids in actions.
    programs: await deps.db.select({ id: programs.id, name: programs.name }).from(programs).orderBy(asc(programs.name)),
  });
}

// ─── Conversation list ────────────────────────────────────────────────────────

const listSchema = z
  .object({
    limit: z.coerce.number("limit must be a number").int("limit must be a whole number").min(1, "limit must be 1 to 200").max(200, "limit must be 1 to 200").default(50),
    // The chat open on screen: listed even before its first message.
    include: uuidParam("include").optional(),
  })
  .strict();

// Conversations that have at least one message, most recent first, with who
// it is and the last message. Empty chats someone opened and left are hidden,
// except the one in `include`.
export async function listConversations(req: Request, deps: ApiDeps): Promise<Response> {
  const { limit, include } = parse(listSchema, queryObject(req), "query");
  const r = await deps.db.execute<{
    id: string; origin: string; last_message_at: string; contact_id: string; name: string | null; phone: string;
    last_body: string | null; last_role: "user" | "bot" | null; last_status: string | null;
  }>(sql`
    SELECT c.id, c.origin, c.last_message_at, k.id AS contact_id, k.name, k.phone,
           m.body AS last_body, m.role AS last_role, m.status AS last_status
    FROM conversations c
    JOIN contacts k ON k.id = c.contact_id
    LEFT JOIN LATERAL (SELECT body, role, status FROM messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1) m ON true
    WHERE m.body IS NOT NULL OR c.id = ${include ?? null}::uuid
    ORDER BY c.last_message_at DESC, c.id DESC
    LIMIT ${limit}`);
  return json({
    conversations: r.rows.map((row) => ({
      id: row.id,
      origin: row.origin,
      lastMessageAt: row.last_message_at,
      contact: { id: row.contact_id, name: row.name, phone: row.phone },
      lastMessage: row.last_body === null ? null : { body: row.last_body.slice(0, 140), role: row.last_role, failed: row.last_status === "failed" },
    })),
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

// Who this is, for the chat header and the lead checklist.
async function contactView(deps: ApiDeps, contactId: string): Promise<ContactView> {
  const [c] = await deps.db
    .select({
      id: contacts.id, name: contacts.name, phone: contacts.phone, email: contacts.email, yearsExperience: contacts.yearsExperience,
      jobRole: contacts.jobRole, interestedProgramId: contacts.interestedProgramId, notInterestedAt: contacts.notInterestedAt,
      programName: programs.name,
    })
    .from(contacts)
    .leftJoin(programs, eq(programs.id, contacts.interestedProgramId))
    .where(eq(contacts.id, contactId));
  const enrolled = await deps.db
    .select({ programId: enrollments.programId, programName: programs.name, cohort: enrollments.cohort })
    .from(enrollments)
    .innerJoin(programs, eq(programs.id, enrollments.programId))
    .where(eq(enrollments.contactId, contactId))
    .orderBy(asc(programs.name));
  const theirLeads = await deps.db
    .select({ programId: leads.programId, programName: programs.name, status: leads.status })
    .from(leads)
    .innerJoin(programs, eq(programs.id, leads.programId))
    .where(eq(leads.contactId, contactId));
  return {
    id: c!.id, name: c!.name, phone: c!.phone, email: c!.email, yearsExperience: c!.yearsExperience, jobRole: c!.jobRole,
    interestedProgram: c!.interestedProgramId ? { id: c!.interestedProgramId, name: c!.programName ?? "" } : null,
    notInterested: c!.notInterestedAt !== null,
    enrollments: enrolled,
    leads: theirLeads,
  };
}

async function mustExist(deps: ApiDeps, conversationId: string) {
  const [c] = await deps.db.select({ id: conversations.id }).from(conversations).where(eq(conversations.id, conversationId));
  if (!c) throw new ApiError(404, "not_found", "No conversation with that id.");
}

async function leaseState(deps: ApiDeps, conversationId: string) {
  const r = await deps.db.execute<{ busy: boolean; pending: boolean }>(sql`
    SELECT (lease_until IS NOT NULL AND lease_until > now()) AS busy,
           EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user' AND m.status = 'pending') AS pending
    FROM conversations c WHERE c.id = ${conversationId}`);
  return r.rows[0]!;
}

// The bot reply written by the decision that handled this message.
async function replyTo(deps: ApiDeps, messageId: number) {
  const [row] = await deps.db
    .select({ id: messages.id, body: messages.body, status: messages.status, decisionId: messages.decisionId })
    .from(decisionMessages)
    .innerJoin(messages, eq(messages.decisionId, decisionMessages.decisionId))
    .where(and(eq(decisionMessages.messageId, messageId), eq(decisionMessages.handled, true)));
  return row ?? null;
}

// Why each failed message failed: the error kind of its latest failed decision.
async function failureKinds(deps: ApiDeps, messageIds: number[]): Promise<Map<number, LlmErrorKind>> {
  if (messageIds.length === 0) return new Map();
  const rows = await deps.db
    .select({ messageId: decisionMessages.messageId, error: botDecisions.error })
    .from(decisionMessages)
    .innerJoin(botDecisions, eq(botDecisions.id, decisionMessages.decisionId))
    .where(and(inArray(decisionMessages.messageId, messageIds), eq(botDecisions.outcome, "failed")))
    .orderBy(desc(botDecisions.createdAt));
  const out = new Map<number, LlmErrorKind>();
  for (const r of rows) if (!out.has(r.messageId)) out.set(r.messageId, (r.error?.split(":")[0] ?? "upstream") as LlmErrorKind);
  return out;
}

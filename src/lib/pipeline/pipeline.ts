// The message pipeline (PLAN.md §4): save the message, then whoever holds
// the conversation's lease handles every pending message, a turn at a time.
//
//   save message (idempotent on client_message_id)
//   take the lease, or leave it to whoever has it
//   per turn: extract (no transaction) → one transaction: fence, lock,
//   re-read, decide(), save, decision log, links, template reply →
//   reword the reply (no transaction)
//   release the lease
//
// No transaction is ever open during an LLM call.

import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { botDecisions, conversations, decisionMessages, leads, messages, tickets } from "@/db/schema";
import { decide } from "../decide/decide";
import type { Decision, Understanding } from "../decide/types";
import type { ExtractionLog, Extractor } from "../llm/extractor";
import type { writeReply } from "../llm/reply";
import type { LlmSettings } from "../llm/settings";
import { templateReply, type ReplyInput } from "../llm/templates";
import { applyDecision, LeadConflict } from "./apply";
import { loadState, recentChat, type Q } from "./state";
import { LEASE_SECONDS, roomForAnotherTurn } from "./timing";

export type PipelineDeps = {
  db: Db;
  extractor: Extractor;
  writeReply: typeof writeReply;
  settings: LlmSettings;
  leaseSeconds?: number; // default LEASE_SECONDS
  // How long this request may run (default REQUEST_SECONDS): no new turn
  // starts unless it can finish in time. Tests pass less.
  requestSeconds?: number;
  // Test seams. Production code passes none.
  hooks?: { beforeRelease?: (conversationId: string) => Promise<void> };
};

export type SubmitResult = {
  messageId: number;
  // done: this request saw it through. queued: another worker has the
  // conversation; the client polls. failed: a key error, nothing replied.
  status: "done" | "queued" | "failed";
};

const MAX_TURNS_PER_LEASE = 3;
const MAX_BATCH_MESSAGES = 5;
const MAX_BATCH_CHARS = 4_000;

// The lease was lost (expired, or taken by another worker): nothing of this
// turn was saved.
export class LeaseLost extends Error {
  constructor() {
    super("The conversation's lease was lost");
    this.name = "LeaseLost";
  }
}

// ─── Entry point ──────────────────────────────────────────────────────────────

export async function submitMessage(
  deps: PipelineDeps,
  m: { conversationId: string; clientMessageId: string; body: string },
): Promise<SubmitResult> {
  const saved = await saveUserMessage(deps.db, m);
  if (saved.status !== "processed") await drain(deps, m.conversationId);
  const [row] = await deps.db.select({ status: messages.status }).from(messages).where(eq(messages.id, saved.id));
  const status = row!.status === "processed" ? "done" : row!.status === "failed" ? "failed" : "queued";
  return { messageId: saved.id, status };
}

// Idempotent on (conversation, client message id). A retry of a failed
// message, or any new message, puts failed messages back to pending so they
// are handled again, in order. Doesn't touch the conversation row, so saving
// never waits on a worker.
export async function saveUserMessage(db: Db, m: { conversationId: string; clientMessageId: string; body: string }) {
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(messages)
      .values({ conversationId: m.conversationId, role: "user", body: m.body, clientMessageId: m.clientMessageId, status: "pending" })
      .onConflictDoNothing({ target: [messages.conversationId, messages.clientMessageId] })
      .returning({ id: messages.id, status: messages.status });
    await tx
      .update(messages)
      .set({ status: "pending" })
      .where(and(eq(messages.conversationId, m.conversationId), eq(messages.role, "user"), eq(messages.status, "failed")));
    if (inserted[0]) return inserted[0];
    const [existing] = await tx
      .select({ id: messages.id, status: messages.status })
      .from(messages)
      .where(and(eq(messages.conversationId, m.conversationId), eq(messages.clientMessageId, m.clientMessageId)));
    return existing!;
  });
}

// ─── The lease ────────────────────────────────────────────────────────────────

// R1: release, commit, then check for pending messages in a new statement.
// A newcomer saves its message before it tries for the lease. If its try
// came before our release, its message was committed before our check, so
// we see it. If it came after, it got the lease. (One statement that
// releases "if nothing is pending" can miss it: the statement sees data from
// when it started but takes the row lock later.)
//
// A request stops starting turns when one more might not finish before the
// function is cut off ("paused"): what's left stays pending, and the
// client's next poll picks it up.
export async function drain(deps: PipelineDeps, conversationId: string): Promise<"drained" | "busy" | "lost" | "paused"> {
  const clock = { startedAt: Date.now(), turns: 0 };
  for (;;) {
    const token = await takeLease(deps.db, conversationId, deps.leaseSeconds ?? LEASE_SECONDS);
    if (!token) return "busy";
    let paused: boolean;
    try {
      paused = await work(deps, conversationId, token, clock);
    } catch (err) {
      if (err instanceof LeaseLost) return "lost";
      throw err; // a crash: the lease stays until it expires
    }
    await deps.hooks?.beforeRelease?.(conversationId);
    await releaseLease(deps.db, conversationId, token);
    if (paused) return "paused";
    if (!(await hasPending(deps.db, conversationId))) return "drained";
  }
}

export async function takeLease(q: Q, conversationId: string, seconds: number): Promise<string | null> {
  const token = randomUUID();
  const r = await q.execute(sql`
    UPDATE conversations SET lease_token = ${token}, lease_until = now() + make_interval(secs => ${seconds})
    WHERE id = ${conversationId} AND (lease_until IS NULL OR lease_until < now())
    RETURNING id`);
  return r.rows.length > 0 ? token : null;
}

async function releaseLease(q: Q, conversationId: string, token: string) {
  await q.execute(sql`
    UPDATE conversations SET lease_token = NULL, lease_until = NULL
    WHERE id = ${conversationId} AND lease_token = ${token}`);
}

async function hasPending(q: Q, conversationId: string): Promise<boolean> {
  const r = await q.execute(sql`
    SELECT 1 FROM messages WHERE conversation_id = ${conversationId} AND role = 'user' AND status = 'pending' LIMIT 1`);
  return r.rows.length > 0;
}

async function renewLease(q: Q, conversationId: string, token: string, seconds: number) {
  const r = await q.execute(sql`
    UPDATE conversations SET lease_until = now() + make_interval(secs => ${seconds})
    WHERE id = ${conversationId} AND lease_token = ${token} AND lease_until > now()
    RETURNING id`);
  if (r.rows.length === 0) throw new LeaseLost();
}

// Inside a turn's transaction: lock the conversation and check we still hold
// a live lease. An expired lease can't commit, even if nobody took it yet.
// NO KEY UPDATE serialises turns and lease changes, but doesn't block a new
// message being saved (its foreign key only needs KEY SHARE).
async function fence(q: Q, conversationId: string, token: string) {
  const r = await q.execute<{ ok: boolean }>(sql`
    SELECT (lease_token = ${token} AND lease_until > now()) AS ok
    FROM conversations WHERE id = ${conversationId} FOR NO KEY UPDATE`);
  if (r.rows[0]?.ok !== true) throw new LeaseLost();
}

// ─── Turns ────────────────────────────────────────────────────────────────────

// True when it stopped for time with messages still pending.
async function work(deps: PipelineDeps, conversationId: string, token: string, clock: { startedAt: number; turns: number }): Promise<boolean> {
  for (let i = 0; i < MAX_TURNS_PER_LEASE; i++) {
    const batch = await loadBatch(deps.db, conversationId);
    if (batch.length === 0) return false;
    if (clock.turns > 0 && !roomForAnotherTurn(clock.startedAt, Date.now(), deps.requestSeconds)) return true;
    await runTurn(deps, conversationId, token, batch);
    clock.turns += 1;
    await renewLease(deps.db, conversationId, token, deps.leaseSeconds ?? LEASE_SECONDS);
  }
  return false;
}

type Batch = { id: number; body: string }[];

// Pending user messages, oldest first: at most 5, at most 4,000 characters
// (always at least one).
async function loadBatch(db: Db, conversationId: string): Promise<Batch> {
  const rows = await db
    .select({ id: messages.id, body: messages.body })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.role, "user"), eq(messages.status, "pending")))
    .orderBy(asc(messages.id))
    .limit(MAX_BATCH_MESSAGES);
  const batch: Batch = [];
  let chars = 0;
  for (const r of rows) {
    if (batch.length > 0 && chars + r.body.length > MAX_BATCH_CHARS) break;
    batch.push(r);
    chars += r.body.length;
  }
  return batch;
}

async function runTurn(deps: PipelineDeps, conversationId: string, token: string, batch: Batch) {
  const { db, settings } = deps;
  const ids = batch.map((m) => m.id);
  const messageText = batch.map((m) => m.body).join("\n");

  // 1. Extraction, outside any transaction.
  const before = await loadState(db, conversationId);
  const outcome = await deps.extractor.extract({
    key: settings.key,
    model: settings.model,
    messageText,
    newMessages: batch.map((m) => m.body),
    recentChat: await recentChat(db, conversationId, ids[0]!),
    pendingQuestion: before.conversation.pendingQuestion,
    known: {
      name: before.contact.name,
      email: before.contact.email,
      yearsExperience: before.contact.yearsExperience,
      jobRole: before.contact.jobRole,
      programId: before.contact.interestedProgramId,
    },
    programs: before.programs,
    openTicketsHere: before.contact.openTickets.filter((t) => t.conversationId === conversationId),
    allOpenTickets: before.contact.openTickets,
  });

  // 2a. Key error: log the attempt, mark the messages failed, no reply.
  if (outcome.kind === "key_error") {
    await db.transaction(async (tx) => {
      await fence(tx, conversationId, token);
      const [d] = await tx
        .insert(botDecisions)
        .values({ conversationId, outcome: "failed", ...logColumns(outcome.log), error: `${outcome.error.kind}: ${outcome.error.message}` })
        .returning({ id: botDecisions.id });
      await tx.insert(decisionMessages).values(ids.map((messageId) => ({ decisionId: d!.id, messageId, handled: false })));
      await tx.update(messages).set({ status: "failed" }).where(and(inArray(messages.id, ids), eq(messages.status, "pending")));
    });
    return;
  }

  // 2b. One transaction: decide on fresh state and save everything.
  const understanding: Understanding = outcome.understanding;
  let committed: Awaited<ReturnType<typeof commitTurn>> | null = null;
  for (let attempt = 0; attempt < 2 && !committed; attempt++) {
    try {
      committed = await commitTurn(deps, { conversationId, token, ids, understanding, log: outcome.log });
    } catch (err) {
      if (!(err instanceof LeadConflict) || attempt === 1) throw err;
    }
  }
  if (!committed) return;

  // 3. Reword the reply, outside any transaction. The template is already
  // saved, so a crash here still leaves a reply.
  const reply = await deps.writeReply({
    key: settings.key,
    model: settings.model,
    language: outcome.kind === "understood" ? outcome.language : "the language of the user's message",
    userMessage: messageText,
    input: committed.replyInput,
  });
  await db
    .update(messages)
    .set({ body: reply.text, status: "final" })
    .where(and(eq(messages.id, committed.replyId), eq(messages.status, "template")));
  await db
    .update(botDecisions)
    .set({ replyFallback: reply.log.fallback !== null, replyLog: reply.log })
    .where(eq(botDecisions.id, committed.decisionId));
}

async function commitTurn(
  deps: PipelineDeps,
  t: { conversationId: string; token: string; ids: number[]; understanding: Understanding; log: ExtractionLog },
) {
  return deps.db.transaction(async (tx) => {
    // Lock order: conversation, then contact.
    await fence(tx, t.conversationId, t.token);
    const [conv] = await tx.select({ contactId: conversations.contactId }).from(conversations).where(eq(conversations.id, t.conversationId));
    await tx.execute(sql`SELECT id FROM contacts WHERE id = ${conv!.contactId} FOR NO KEY UPDATE`);

    const state = await loadState(tx, t.conversationId);
    const decision: Decision = decide({ ...state, understanding: t.understanding });

    const [d] = await tx
      .insert(botDecisions)
      .values({
        conversationId: t.conversationId,
        outcome: "no_change",
        intents: t.understanding.ok ? t.understanding.intents : [],
        extracted: t.understanding.ok ? { accepted: t.understanding.details.accepted, unverified: t.understanding.details.unverified, flags: t.understanding.details.flags, wrongFields: t.understanding.wrongFields, refusedFields: t.understanding.refusedFields, programChange: t.understanding.programChange, issues: t.understanding.issues } : null,
        rejected: t.understanding.ok ? t.understanding.details.rejected : null,
        actions: decision.actions,
        rulesFired: decision.rules,
        ...logColumns(t.log),
        error: t.log.error ? `${t.log.error.kind}: ${t.log.error.message}` : null,
        extractionFallback: !t.understanding.ok,
      })
      .returning({ id: botDecisions.id });
    const decisionId = d!.id;

    const applied = await applyDecision(tx, { conversationId: t.conversationId, contactId: conv!.contactId, decisionId }, decision);
    if (applied.changed) await tx.update(botDecisions).set({ outcome: "applied" }).where(eq(botDecisions.id, decisionId));

    await tx.insert(decisionMessages).values(t.ids.map((messageId) => ({ decisionId, messageId, handled: true })));
    await tx.update(messages).set({ status: "processed" }).where(inArray(messages.id, t.ids));

    const leadRows = await tx.select({ id: leads.id, programId: leads.programId }).from(leads).where(eq(leads.contactId, conv!.contactId));
    const ticketRows = await tx.select({ id: tickets.id, publicId: tickets.publicId, summary: tickets.summary }).from(tickets).where(eq(tickets.contactId, conv!.contactId));
    const c = state.contact;
    const replyInput: ReplyInput = {
      decision,
      programs: state.programs,
      leads: leadRows,
      tickets: ticketRows,
      createdTicketIds: applied.createdTicketIds,
      previousQuestion: state.conversation.pendingQuestion,
      recent: await recentChat(tx, t.conversationId, t.ids[0]!),
      about: {
        jobRole: decision.contact.set.jobRole ?? c.jobRole,
        yearsExperience: decision.contact.set.yearsExperience ?? c.yearsExperience,
        programId: decision.contact.interestedProgramId ?? c.interestedProgramId,
        enrolledIn: c.enrollments.map((e) => e.programId),
      },
    };
    const [reply] = await tx
      .insert(messages)
      .values({ conversationId: t.conversationId, role: "bot", body: templateReply(replyInput), status: "template", decisionId })
      .returning({ id: messages.id });
    return { decisionId, replyId: reply!.id, replyInput };
  });
}

const logColumns = (log: ExtractionLog) => ({
  model: log.model,
  servedModel: log.servedModel,
  promptVersion: log.promptVersion,
  latencyMs: log.latencyMs,
  tokensIn: log.tokensIn,
  tokensOut: log.tokensOut,
  rawOutput: log.raw,
});

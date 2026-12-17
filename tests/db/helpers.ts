import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeEach } from "vitest";
import { createDb, type Db } from "@/db/client";
import { botDecisions, contacts, conversations, messages, programs } from "@/db/schema";
import { testDbUrl } from "./test-db-url";

// One pool per test file, emptied before each test.
export function setupTestDb(): Db {
  const { db, pool } = createDb(testDbUrl());
  beforeEach(async () => {
    await db.execute(sql`
      TRUNCATE nudges, tickets, decision_messages, messages, bot_decisions,
               leads, conversations, enrollments, contacts, programs
      RESTART IDENTITY CASCADE`);
    await db.execute(sql`ALTER SEQUENCE ticket_public_seq RESTART WITH 1001`);
  });
  afterAll(() => pool.end());
  return db;
}

let phoneCounter = 0;
export function fakePhone(): string {
  phoneCounter += 1;
  return `+91888${String(Date.now() % 1000).padStart(3, "0")}${String(phoneCounter).padStart(4, "0")}`;
}

export async function makeProgram(db: Db, slug = `prog-${randomUUID().slice(0, 8)}`) {
  const [row] = await db
    .insert(programs)
    .values({ slug, name: slug, description: "test program" })
    .returning();
  return row!;
}

export async function makeContact(db: Db, overrides: Partial<typeof contacts.$inferInsert> = {}) {
  const [row] = await db
    .insert(contacts)
    .values({ phone: fakePhone(), ...overrides })
    .returning();
  return row!;
}

export async function makeConversation(db: Db, contactId: string) {
  const [row] = await db.insert(conversations).values({ contactId }).returning();
  return row!;
}

export async function makeDecision(db: Db, conversationId: string) {
  const [row] = await db
    .insert(botDecisions)
    .values({ conversationId, outcome: "applied" })
    .returning();
  return row!;
}

export async function makeUserMessage(db: Db, conversationId: string, clientMessageId = randomUUID()) {
  const [row] = await db
    .insert(messages)
    .values({ conversationId, role: "user", body: "hi", clientMessageId, status: "pending" })
    .returning();
  return row!;
}

export async function makeBotMessage(db: Db, conversationId: string) {
  const [row] = await db
    .insert(messages)
    .values({ conversationId, role: "bot", body: "hello", status: "final" })
    .returning();
  return row!;
}

// Drizzle wraps driver errors; the Postgres error (with .constraint) is the cause.
function pgError(err: unknown): { code?: string; constraint?: string } {
  let e: unknown = err;
  for (let i = 0; i < 5 && e; i++) {
    const candidate = e as { code?: string; constraint?: string; cause?: unknown };
    if (candidate.code && /^[0-9A-Z]{5}$/.test(candidate.code)) return candidate;
    e = candidate.cause;
  }
  return {};
}

// Asserts the promise fails because of exactly this constraint.
export async function expectViolation(promise: Promise<unknown>, constraint: string) {
  try {
    await promise;
  } catch (err) {
    const pg = pgError(err);
    if (pg.constraint === constraint) return;
    throw new Error(
      `expected violation of ${constraint}, got ${pg.code ?? "?"} on ${pg.constraint ?? "?"}: ${String(err)}`,
    );
  }
  throw new Error(`expected violation of ${constraint}, but the write succeeded`);
}

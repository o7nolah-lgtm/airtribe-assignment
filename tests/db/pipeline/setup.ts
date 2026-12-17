import { eq, sql } from "drizzle-orm";
import { Client } from "pg";
import type { Db } from "@/db/client";
import { contacts, conversations, decisionMessages, messages, programs } from "@/db/schema";
import { DEFAULT_MODEL } from "@/lib/llm/config";
import type { Extractor } from "@/lib/llm/extractor";
import type { PipelineDeps } from "@/lib/pipeline/pipeline";
import { fakePhone } from "../helpers";
import { testDbUrl } from "../test-db-url";
import { fakeWriteReply } from "./fakes";

export async function world(db: Db) {
  const [pm, da] = await db
    .insert(programs)
    .values([
      { slug: "product-management", name: "Product Management", description: "Product thinking and delivery." },
      { slug: "data-analytics", name: "Data Analytics", description: "SQL, Excel and dashboards." },
    ])
    .returning();
  const [contact] = await db.insert(contacts).values({ phone: fakePhone() }).returning();
  const [conv] = await db.insert(conversations).values({ contactId: contact!.id }).returning();
  return { pm: pm!, da: da!, contact: contact!, conv: conv! };
}

export const depsFor = (db: Db, extractor: Extractor, over: Partial<PipelineDeps> = {}): PipelineDeps => ({
  db,
  extractor,
  writeReply: fakeWriteReply,
  settings: { key: "sk-or-v1-fake-test-key-not-real", model: DEFAULT_MODEL },
  ...over,
});

export async function userMessages(db: Db, conversationId: string) {
  return db.select().from(messages).where(eq(messages.conversationId, conversationId)).orderBy(messages.id);
}

export async function handledLinks(db: Db, messageId: number) {
  return db.select().from(decisionMessages).where(eq(decisionMessages.messageId, messageId));
}

export async function lease(db: Db, conversationId: string) {
  const [c] = await db.select({ token: conversations.leaseToken, until: conversations.leaseUntil }).from(conversations).where(eq(conversations.id, conversationId));
  return c!;
}

// A separate connection that can hold a row lock while the pipeline runs.
export async function lockHolder() {
  const client = new Client({ connectionString: testDbUrl() });
  await client.connect();
  const pid = (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
  return {
    pid,
    async lockConversation(id: string) {
      await client.query("BEGIN");
      // The same lock a turn takes: blocks lease changes, not message saves.
      await client.query("SELECT 1 FROM conversations WHERE id = $1 FOR NO KEY UPDATE", [id]);
    },
    // Holds up every turn just before it writes its decision.
    async lockDecisions() {
      await client.query("BEGIN");
      await client.query("LOCK TABLE bot_decisions IN SHARE MODE");
    },
    commit: () => client.query("COMMIT"),
    end: () => client.end(),
  };
}

// Waits until this many sessions are waiting on a lock.
export async function waitUntilWaiting(db: Db, n: number, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`);
    if (r.rows[0]!.n >= n) return;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error(`fewer than ${n} sessions ever waited on a lock`);
}

// Waits until some other session is blocked by this pid's locks.
export async function waitUntilSomeoneBlockedBy(db: Db, pid: number, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))`);
    if (r.rows[0]!.n > 0) return;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error(`nobody became blocked by pid ${pid}`);
}

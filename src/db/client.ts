import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

// node-postgres everywhere (local Docker and Neon): it supports interactive
// transactions, which the message pipeline needs (PLAN.md §4).
//
// On Vercel, DATABASE_URL is Neon's pooled connection (PgBouncer, transaction
// mode). The app needs nothing a pooled connection lacks: every transaction
// is one BEGIN … COMMIT, with no session settings, advisory locks, LISTEN or
// named prepared statements. Migrations use the direct connection
// (scripts/deploy-db.ts).

// Remote databases (Neon) get sslmode=verify-full: what pg already does for
// "require", said explicitly, so pg doesn't log its SSL warning on every cold
// start. Local databases (Docker, tests) stay without SSL.
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function withSsl(connectionString: string): string {
  const url = new URL(connectionString);
  if (LOCAL_HOSTS.has(url.hostname)) return connectionString;
  url.searchParams.set("sslmode", "verify-full");
  return url.toString();
}

export function createDb(connectionString: string) {
  const pool = new Pool({ connectionString: withSsl(connectionString), max: 5 });
  return { db: drizzle(pool, { schema }), pool };
}

export type Db = ReturnType<typeof createDb>["db"];

// One pool per server process. Cached on globalThis so Next.js dev reloads
// don't open a new pool on every change.
const globalForDb = globalThis as unknown as { __airtribeDb?: ReturnType<typeof createDb> };

export function getDb(): Db {
  if (!globalForDb.__airtribeDb) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    globalForDb.__airtribeDb = createDb(url);
  }
  return globalForDb.__airtribeDb.db;
}

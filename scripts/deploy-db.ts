// One command for a hosted database (Neon): run the migrations, then the
// seed (programs and the demo contacts only; no conversations or messages).
//
//   npm run db:deploy
//
// Uses DATABASE_URL_UNPOOLED, Neon's direct connection: migrations need a
// session of their own, which the pooled connection (PgBouncer in
// transaction mode) doesn't give. Read from the environment, or from
// .env.neon.local (git-ignored). Never from .env.local, so it can't pick up
// the local database by mistake. The connection string is never printed:
// only its host and database name.

import { existsSync } from "node:fs";
import { createDb } from "../src/db/client";
import { runMigrations } from "../src/db/migrate";
import { seed } from "../src/db/seed";

const ENV_FILE = ".env.neon.local";

export function describeTarget(url: string): { host: string; database: string; pooled: boolean } {
  const u = new URL(url);
  return { host: u.hostname, database: u.pathname.replace(/^\//, ""), pooled: u.hostname.includes("-pooler") };
}

async function main() {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const url = process.env.DATABASE_URL_UNPOOLED;
  if (!url) {
    console.error(`DATABASE_URL_UNPOOLED is not set. Put Neon's direct connection string in ${ENV_FILE} (see README, "Deploy").`);
    process.exit(1);
  }
  const target = describeTarget(url);
  if (target.pooled) {
    console.error(`${target.host} is Neon's pooled host. Use the direct one (no "-pooler" in the host).`);
    process.exit(1);
  }
  console.log(`Database: ${target.database} on ${target.host}`);
  await runMigrations(url);
  console.log("migrations applied");
  const { db, pool } = createDb(url);
  try {
    console.log("seeded", await seed(db));
  } finally {
    await pool.end();
  }
}

if (process.argv[1]?.endsWith("deploy-db.ts")) {
  main().catch((err) => {
    // pg errors can carry the connection string; print the message only.
    console.error(err instanceof Error ? err.message.replace(/postgres(ql)?:\/\/\S+/g, "[connection string]") : "failed");
    process.exit(1);
  });
}

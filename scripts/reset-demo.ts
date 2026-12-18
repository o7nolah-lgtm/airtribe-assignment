// Resets the demo data: deletes every chat, message, decision, lead, ticket,
// nudge, enrollment and contact, then seeds again (programs and the demo
// contacts). Programs are updated, not deleted.
//
//   npm run db:reset-demo            the database in DATABASE_URL (.env.local)
//   npm run db:reset-demo -- --neon  Neon's direct DATABASE_URL_UNPOOLED (.env.neon.local)
//
// Shows which database it will clear and asks you to type its name first.
// The connection string is never printed.

import { existsSync } from "node:fs";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { sql } from "drizzle-orm";
import { createDb } from "../src/db/client";
import { seed } from "../src/db/seed";
import { describeTarget } from "./deploy-db";
import { loadLocalEnv } from "./load-env";

async function main() {
  const neon = process.argv.includes("--neon");
  if (neon) {
    if (existsSync(".env.neon.local")) process.loadEnvFile(".env.neon.local");
  } else {
    loadLocalEnv();
  }
  const name = neon ? "DATABASE_URL_UNPOOLED" : "DATABASE_URL";
  const url = process.env[name];
  if (!url) {
    console.error(`${name} is not set.`);
    process.exit(1);
  }
  const target = describeTarget(url);
  console.log(`About to DELETE all chats, leads, tickets and contacts in:\n  database ${target.database} on ${target.host}\nthen seed the demo data again.`);

  const rl = createInterface({ input: stdin, output: stdout });
  const answer = await rl.question(`Type the database name (${target.database}) to confirm: `);
  rl.close();
  if (answer.trim() !== target.database) {
    console.log("Not confirmed. Nothing was changed.");
    process.exit(1);
  }

  const { db, pool } = createDb(url);
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        TRUNCATE nudges, tickets, decision_messages, messages, bot_decisions,
                 leads, conversations, enrollments, contacts
        RESTART IDENTITY CASCADE`);
      await tx.execute(sql`ALTER SEQUENCE ticket_public_seq RESTART WITH 1001`);
    });
    console.log("cleared");
    console.log("seeded", await seed(db));
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message.replace(/postgres(ql)?:\/\/\S+/g, "[connection string]") : "failed");
  process.exit(1);
});

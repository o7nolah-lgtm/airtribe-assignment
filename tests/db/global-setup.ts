import { Client } from "pg";
import { runMigrations } from "../../src/db/migrate";
import { testDbUrl } from "./test-db-url";

// Fresh schema for every test run, built from the real migrations.
export default async function setup() {
  const url = testDbUrl();
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("DROP SCHEMA IF EXISTS public CASCADE");
    await client.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
    await client.query("CREATE SCHEMA public");
  } finally {
    await client.end();
  }
  await runMigrations(url);
}

import { createDb } from "../src/db/client";
import { seed } from "../src/db/seed";
import { loadLocalEnv, requireEnv } from "./load-env";

loadLocalEnv();
const { db, pool } = createDb(requireEnv("DATABASE_URL"));
try {
  const result = await seed(db);
  console.log("seeded", result);
} finally {
  await pool.end();
}

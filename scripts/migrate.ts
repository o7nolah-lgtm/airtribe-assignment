import { runMigrations } from "../src/db/migrate";
import { loadLocalEnv, requireEnv } from "./load-env";

loadLocalEnv();
await runMigrations(requireEnv("DATABASE_URL"));
console.log("migrations applied");

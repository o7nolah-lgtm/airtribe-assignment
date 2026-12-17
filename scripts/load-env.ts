import { existsSync } from "node:fs";

// Scripts run outside Next.js, so load .env.local ourselves (Node 24 built-in,
// no dotenv). Values already in the environment win.
export function loadLocalEnv() {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (see .env.example)`);
  return value;
}

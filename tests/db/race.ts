import { Client } from "pg";
import { testDbUrl } from "./test-db-url";

// Forces two writes to genuinely overlap, instead of hoping Promise.all
// interleaves them:
//   1. connection A opens a transaction and writes (not committed)
//   2. connection B starts the same write
//   3. we wait until Postgres reports B as blocked on A's lock
//   4. A commits or rolls back, then B's result is returned
// If B never blocks (e.g. the constraint is missing), step 3 throws.

export type RaceResult<T> = { a: T; b: { ok: true; value: T } | { ok: false; error: PgError } };
export type PgError = Error & { code?: string; constraint?: string };

export async function race<T>(
  write: (client: Client) => Promise<T>,
  finishA: "commit" | "rollback",
): Promise<RaceResult<T>> {
  const a = new Client({ connectionString: testDbUrl() });
  const b = new Client({ connectionString: testDbUrl() });
  await Promise.all([a.connect(), b.connect()]);
  try {
    const bPid = (await b.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;

    await a.query("BEGIN");
    const aValue = await write(a);

    const bSettled = write(b).then(
      (value) => ({ ok: true as const, value }),
      (error: PgError) => ({ ok: false as const, error }),
    );

    await waitUntilBlocked(a, bPid);
    await a.query(finishA === "commit" ? "COMMIT" : "ROLLBACK");

    return { a: aValue, b: await bSettled };
  } finally {
    await Promise.all([a.end(), b.end()]);
  }
}

async function waitUntilBlocked(observer: Client, pid: number, timeoutMs = 3000) {
  // The observer is inside A's open transaction, which keeps one
  // pg_stat_activity snapshot until it is cleared.
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await observer.query("SELECT pg_stat_clear_snapshot()");
    const { rows } = await observer.query<{ wait_event_type: string | null }>(
      "SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1",
      [pid],
    );
    if (rows[0]?.wait_event_type === "Lock") return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("second write never blocked on the first: the writes did not conflict");
}

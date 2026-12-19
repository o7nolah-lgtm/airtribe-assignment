// A turn the database refuses must not jam the chat, and a blank summary
// from the model must not be refused at all.

import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { botDecisions, enrollments, tickets } from "@/db/schema";
import { drain, submitMessage } from "@/lib/pipeline/pipeline";
import { setupTestDb } from "../helpers";
import { FakeExtractor, understood } from "./fakes";
import { depsFor, lease, userMessages, world } from "./setup";

const db = setupTestDb();
const issue = (summary: string) => ({ category: "recording" as const, summary, details: "won't play", vague: false, claims_paid: false, program: null, match: "new" as const, ticket: null });
const learner = async () => {
  const w = await world(db);
  await db.insert(enrollments).values({ contactId: w.contact.id, programId: w.pm.id, cohort: "Cohort 1" });
  return w;
};
const send = (deps: ReturnType<typeof depsFor>, conversationId: string, body: string) => submitMessage(deps, { conversationId, clientMessageId: randomUUID(), body });

describe("a turn that can't be saved", () => {
  it("a blank ticket summary falls back to the details", async () => {
    const { conv } = await learner();
    const deps = depsFor(db, new FakeExtractor((req) => understood(req, { intents: ["support_issue"], issues: [issue("  ")] })));
    expect((await send(deps, conv.id, "recording won't play")).status).toBe("done");
    expect((await db.select().from(tickets)).map((t) => t.summary)).toEqual(["won't play"]);
  });

  it("is marked failed once, frees the chat and isn't run again by itself", async () => {
    const { conv } = await learner();
    let refuse = true; // a null character: Postgres refuses the whole turn
    const extractor = new FakeExtractor((req) => understood(req, { intents: ["support_issue"], issues: [issue(refuse ? "bad \u0000 text" : "Recording won't play")] }));
    const deps = depsFor(db, extractor);

    expect((await send(deps, conv.id, "recording won't play")).status).toBe("failed");
    expect((await userMessages(db, conv.id)).map((m) => m.status)).toEqual(["failed"]);
    expect((await lease(db, conv.id)).token).toBeNull();
    const [d] = await db.select().from(botDecisions).where(eq(botDecisions.conversationId, conv.id));
    expect(d).toMatchObject({ outcome: "failed" });
    expect(d!.error).toMatch(/^bad_output: couldn't save the turn \(/);

    expect(await drain(deps, conv.id)).toBe("drained"); // what the next poll does
    expect(extractor.calls).toHaveLength(1);

    refuse = false;
    expect((await send(deps, conv.id, "hello?")).status).toBe("done");
    expect(await db.$count(tickets, sql`true`)).toBe(1);
  });
});

import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { submitMessage } from "@/lib/pipeline/pipeline";
import { setupTestDb } from "../helpers";
import { FakeExtractor, understood } from "./fakes";
import { depsFor, handledLinks, lease, lockHolder, userMessages, waitUntilSomeoneBlockedBy, world } from "./setup";

// R1 (PLAN.md §4): a message saved while the worker releases the lease must
// still be handled. No polling here: if the worker doesn't see it, nobody does.
//
// The race, made deterministic: the worker's release statement is held up
// on the conversation row by a plain row lock from another connection. While
// it waits, a newcomer saves a message and tries for the lease. The lease is
// still visibly held, so the newcomer's attempt fails at once ("queued").
// Then the row lock goes away and the release finishes.
//   Old release (one statement: "release if nothing is pending"): its check
//   saw the data from when the statement started, before the newcomer's
//   message, so it releases and the message is stranded.
//   Fixed release (release, commit, then check for pending again): the check
//   is a new statement, sees the message, and handles it.

const db = setupTestDb();

describe("R1: release and recheck", () => {
  it("a message that arrives while the lease is being released is still handled", async () => {
    const { conv } = await world(db);
    const extractor = new FakeExtractor((req) => understood(req, { intents: ["greeting"] }));
    const x = await lockHolder();
    let lockedOnce = false;
    let signalLocked!: () => void;
    const locked = new Promise<void>((r) => (signalLocked = r));

    try {
      const worker = submitMessage(
        depsFor(db, extractor, {
          hooks: {
            // Just before the worker's first release, another connection takes
            // a row lock on the conversation.
            beforeRelease: async (id) => {
              if (lockedOnce) return;
              lockedOnce = true;
              await x.lockConversation(id);
              signalLocked();
            },
          },
        }),
        { conversationId: conv.id, clientMessageId: randomUUID(), body: "hello" },
      );

      await locked;
      await waitUntilSomeoneBlockedBy(db, x.pid); // the worker's release is waiting on the row

      const newcomer = await submitMessage(depsFor(db, extractor), { conversationId: conv.id, clientMessageId: randomUUID(), body: "are you there?" });
      expect(newcomer.status).toBe("queued"); // it saw the lease held and left it to the worker

      await x.commit();
      await worker;

      const all = await userMessages(db, conv.id);
      const user = all.filter((m) => m.role === "user");
      expect(user.map((m) => [m.body, m.status])).toEqual([
        ["hello", "processed"],
        ["are you there?", "processed"],
      ]);
      for (const m of user) expect((await handledLinks(db, m.id)).filter((l) => l.handled)).toHaveLength(1);
      expect(all.filter((m) => m.role === "bot")).toHaveLength(2);
      expect((await lease(db, conv.id)).token).toBeNull();
    } finally {
      await x.end();
    }
  });
});

import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { botDecisions, contacts, conversations, decisionMessages, leads, messages } from "@/db/schema";
import type { ExtractRequest } from "@/lib/llm/extractor";
import { drain, submitMessage } from "@/lib/pipeline/pipeline";
import { TURN_WORST_SECONDS } from "@/lib/pipeline/timing";
import { setupTestDb } from "../helpers";
import { FakeExtractor, keyError, said, sleep, understood, years } from "./fakes";
import { depsFor, handledLinks, lease, lockHolder, userMessages, waitUntilWaiting, world } from "./setup";

const db = setupTestDb();

// A fake model that reads whatever details these tests use from the
// messages it is given.
function readsDetails(req: ExtractRequest) {
  const t = req.messageText;
  const has = (s: string) => t.includes(s);
  return understood(req, { intents: ["lead_interest"] }, {
    name: has("Meera Iyer") ? said("Meera Iyer") : null,
    email: has("meera.iyer@example.com") ? said("meera.iyer@example.com") : null,
    experience: has("3 years") ? years(3, "3 years") : null,
    job_role: has("QA engineer") ? said("QA engineer") : null,
    program: has("Product Management") ? said("Product Management") : null,
  });
}
const FULL_LEAD = "I'm Meera Iyer, meera.iyer@example.com, 3 years as a QA engineer, interested in Product Management";

const send = (deps: ReturnType<typeof depsFor>, conversationId: string, body: string, clientMessageId = randomUUID()) =>
  submitMessage(deps, { conversationId, clientMessageId, body });

async function decisionsFor(conversationId: string) {
  return db.select().from(botDecisions).where(eq(botDecisions.conversationId, conversationId)).orderBy(botDecisions.createdAt);
}

async function everyMessageHandledOnce(conversationId: string) {
  const all = await userMessages(db, conversationId);
  for (const m of all.filter((x) => x.role === "user")) {
    expect(m.status, m.body).toBe("processed");
    expect((await handledLinks(db, m.id)).filter((l) => l.handled), m.body).toHaveLength(1);
  }
}

describe("two quick messages in one conversation", () => {
  it("both are handled, once each, and neither overwrites the other", async () => {
    const { conv, contact } = await world(db);
    const extractor = new FakeExtractor(async (req) => {
      await sleep(100); // the second message arrives while the first is being read
      return readsDetails(req);
    });
    const deps = depsFor(db, extractor);
    const [a, b] = await Promise.all([send(deps, conv.id, "I'm Meera Iyer"), sleep(20).then(() => send(deps, conv.id, "meera.iyer@example.com"))]);

    expect([a.status, b.status].sort()).toEqual(["done", "queued"]); // one worker, the other left it to them
    await everyMessageHandledOnce(conv.id);
    const [c] = await db.select().from(contacts).where(eq(contacts.id, contact.id));
    expect([c!.name, c!.email]).toEqual(["Meera Iyer", "meera.iyer@example.com"]);
    const bot = (await userMessages(db, conv.id)).filter((m) => m.role === "bot");
    expect(bot).toHaveLength((await decisionsFor(conv.id)).length); // one reply per turn
    expect((await lease(db, conv.id)).token).toBeNull();
  });
});

// A request may run at most REQUEST_SECONDS (the routes' maxDuration). It
// doesn't start a turn that might not finish in time; what's left waits for
// the next poll instead of being cut off halfway.
describe("a request that is running out of time", () => {
  it("doesn't start another turn: the message stays pending for the next poll", async () => {
    const { conv } = await world(db);
    let sent = false;
    const extractor = new FakeExtractor(async (req) => {
      if (!sent) {
        sent = true; // a second message arrives while the first is being read
        await send(depsFor(db, extractor), conv.id, "meera.iyer@example.com");
      }
      return readsDetails(req);
    });
    // Less than one worst-case turn: after the first turn there's no room.
    const deps = depsFor(db, extractor, { requestSeconds: TURN_WORST_SECONDS - 1 });
    const first = await send(deps, conv.id, "I'm Meera Iyer");

    expect(first.status).toBe("done");
    expect(extractor.calls).toHaveLength(1);
    const left = (await userMessages(db, conv.id)).filter((m) => m.role === "user" && m.status === "pending");
    expect(left.map((m) => m.body)).toEqual(["meera.iyer@example.com"]);
    expect((await lease(db, conv.id)).token).toBeNull(); // the next poll can take it at once

    expect(await drain(depsFor(db, extractor), conv.id)).toBe("drained");
    await everyMessageHandledOnce(conv.id);
  });

  it("with time left, the same request handles the next message too", async () => {
    const { conv } = await world(db);
    let sent = false;
    const extractor = new FakeExtractor(async (req) => {
      if (!sent) {
        sent = true;
        await send(depsFor(db, extractor, { requestSeconds: 0 }), conv.id, "meera.iyer@example.com");
      }
      return readsDetails(req);
    });
    await send(depsFor(db, extractor), conv.id, "I'm Meera Iyer");
    expect(extractor.calls).toHaveLength(2);
    await everyMessageHandledOnce(conv.id);
  });
});

describe("double-send: the same client message id twice", () => {
  it("at the same time: one message, one decision, one reply", async () => {
    const { conv } = await world(db);
    const extractor = new FakeExtractor(async (req) => {
      await sleep(50);
      return readsDetails(req);
    });
    const deps = depsFor(db, extractor);
    const id = randomUUID();
    const results = await Promise.all([send(deps, conv.id, "I'm Meera Iyer", id), send(deps, conv.id, "I'm Meera Iyer", id)]);

    expect(results[0]!.messageId).toBe(results[1]!.messageId);
    const all = await userMessages(db, conv.id);
    expect(all.filter((m) => m.role === "user")).toHaveLength(1);
    expect(all.filter((m) => m.role === "bot")).toHaveLength(1);
    expect(await decisionsFor(conv.id)).toHaveLength(1);
    expect(extractor.calls).toHaveLength(1);
  });

  it("again after it was handled: nothing new happens", async () => {
    const { conv } = await world(db);
    const extractor = new FakeExtractor(readsDetails);
    const deps = depsFor(db, extractor);
    const id = randomUUID();
    await send(deps, conv.id, "I'm Meera Iyer", id);
    const again = await send(deps, conv.id, "I'm Meera Iyer", id);
    expect(again.status).toBe("done");
    expect(extractor.calls).toHaveLength(1);
    expect((await userMessages(db, conv.id)).filter((m) => m.role === "bot")).toHaveLength(1);
  });
});

describe("crash after commit", () => {
  it("the reply is already saved (the template), and the next message is handled once the lease expires", async () => {
    const { conv } = await world(db);
    const extractor = new FakeExtractor(readsDetails);
    const crashing = depsFor(db, extractor, {
      writeReply: async () => {
        throw new Error("process died");
      },
    });
    await expect(send(crashing, conv.id, "I'm Meera Iyer")).rejects.toThrow("process died");

    const all = await userMessages(db, conv.id);
    expect(all.map((m) => [m.role, m.status])).toEqual([["user", "processed"], ["bot", "template"]]);
    expect(all[1]!.body.length).toBeGreaterThan(0);
    expect(all[1]!.decisionId).not.toBeNull();
    expect((await lease(db, conv.id)).token).not.toBeNull(); // the crashed worker never released it

    // Until it expires, a new message waits; after, it is handled.
    const waiting = await send(depsFor(db, extractor), conv.id, "meera.iyer@example.com");
    expect(waiting.status).toBe("queued");
    await db.update(conversations).set({ leaseUntil: sql`now() - interval '1 second'` }).where(eq(conversations.id, conv.id));
    expect(await drain(depsFor(db, extractor), conv.id)).toBe("drained");
    await everyMessageHandledOnce(conv.id);
  });
});

describe("an expired lease can't commit", () => {
  it("another worker took over: the slow one saves nothing", async () => {
    const { conv } = await world(db);
    const fast = new FakeExtractor(readsDetails);
    let tookOver = false;
    const slow = new FakeExtractor(async (req) => {
      // While the slow worker reads, its lease runs out and a second worker
      // handles the same message.
      await db.update(conversations).set({ leaseUntil: sql`now() - interval '1 second'` }).where(eq(conversations.id, conv.id));
      tookOver = (await drain(depsFor(db, fast), conv.id)) === "drained";
      return readsDetails(req);
    });

    const r = await send(depsFor(db, slow), conv.id, "I'm Meera Iyer");
    expect(tookOver).toBe(true);
    expect(r.status).toBe("done"); // handled, by the other worker
    await everyMessageHandledOnce(conv.id);
    expect(await decisionsFor(conv.id)).toHaveLength(1);
    expect((await userMessages(db, conv.id)).filter((m) => m.role === "bot")).toHaveLength(1);
  });

  it("nobody took over: still nothing is saved, and the message waits for the next worker", async () => {
    const { conv } = await world(db);
    const slow = new FakeExtractor(async (req) => {
      await db.update(conversations).set({ leaseUntil: sql`now() - interval '1 second'` }).where(eq(conversations.id, conv.id));
      return readsDetails(req);
    });
    const r = await send(depsFor(db, slow), conv.id, "I'm Meera Iyer");
    expect(r.status).toBe("queued");
    expect(await decisionsFor(conv.id)).toHaveLength(0);

    expect(await drain(depsFor(db, new FakeExtractor(readsDetails)), conv.id)).toBe("drained");
    await everyMessageHandledOnce(conv.id);
  });
});

describe("a failed message, then a new one", () => {
  it("the key error fails the message with no reply; the next message handles both, in order", async () => {
    const { conv } = await world(db);
    const extractor = new FakeExtractor((req, call) => (call === 1 ? keyError("no_credits") : readsDetails(req)));
    const deps = depsFor(db, extractor);

    const first = await send(deps, conv.id, "I'm Meera Iyer");
    expect(first.status).toBe("failed");
    expect((await userMessages(db, conv.id)).map((m) => [m.role, m.status])).toEqual([["user", "failed"]]);
    const [failed] = await decisionsFor(conv.id);
    expect(failed).toMatchObject({ outcome: "failed", error: "no_credits: fake key error" });

    const second = await send(deps, conv.id, "meera.iyer@example.com");
    expect(second.status).toBe("done");
    expect(extractor.calls[1]!.newMessages).toEqual(["I'm Meera Iyer", "meera.iyer@example.com"]); // in order
    await everyMessageHandledOnce(conv.id);

    // The first message is linked to both attempts; only the second handled it.
    const links = await handledLinks(db, first.messageId);
    expect(links.map((l) => [l.decisionId === failed!.id, l.handled]).sort()).toEqual([[false, true], [true, false]]);
    expect((await userMessages(db, conv.id)).filter((m) => m.role === "bot")).toHaveLength(1);
  });

  it("retrying the failed message itself: handled once, not duplicated", async () => {
    const { conv } = await world(db);
    const extractor = new FakeExtractor((req, call) => (call === 1 ? keyError("rate_limited") : readsDetails(req)));
    const deps = depsFor(db, extractor);
    const id = randomUUID();
    expect((await send(deps, conv.id, "I'm Meera Iyer", id)).status).toBe("failed");
    expect((await send(deps, conv.id, "I'm Meera Iyer", id)).status).toBe("done");
    expect((await userMessages(db, conv.id)).filter((m) => m.role === "user")).toHaveLength(1);
    await everyMessageHandledOnce(conv.id);
  });
});

describe("two chats for the same contact", () => {
  it("both complete the same lead at once: one lead, and the other chat is told it exists", async () => {
    const { contact, pm } = await world(db);
    const [convB] = await db.insert(conversations).values({ contactId: contact.id }).returning();
    const [convA] = await db.select().from(conversations).where(and(eq(conversations.contactId, contact.id), sql`${conversations.id} <> ${convB!.id}`));
    // Both turns are held just before writing their decision, so both are
    // in their transactions at once. With the contact lock, the second waits
    // for the first before it reads anything; without it, both would read
    // "no lead yet".
    const x = await lockHolder();
    try {
      await x.lockDecisions();
      const deps = depsFor(db, new FakeExtractor(readsDetails));
      const both = Promise.all([send(deps, convA!.id, FULL_LEAD), send(deps, convB!.id, FULL_LEAD)]);
      await waitUntilWaiting(db, 2);
      await x.commit();
      await both;
    } finally {
      await x.end();
    }

    expect(await db.select().from(leads).where(eq(leads.contactId, contact.id))).toHaveLength(1);
    const actions = [...(await decisionsFor(convA!.id)), ...(await decisionsFor(convB!.id))].map((d) => (d.actions as { type: string }[]).map((a) => a.type));
    expect(actions.flat().sort()).toEqual(["ALREADY_LEAD", "CREATE_LEAD"]);
    const [lead] = await db.select().from(leads).where(eq(leads.contactId, contact.id));
    expect(lead).toMatchObject({ programId: pm.id, fullName: "Meera Iyer", status: "active" });
    await everyMessageHandledOnce(convA!.id);
    await everyMessageHandledOnce(convB!.id);
  });
});

describe("a failed decision never handles a message", () => {
  it("across all of the above shapes: failed decisions only ever have unhandled links", async () => {
    const { conv } = await world(db);
    const extractor = new FakeExtractor((req, call) => (call <= 2 ? keyError("invalid_key") : readsDetails(req)));
    const deps = depsFor(db, extractor);
    await send(deps, conv.id, "I'm Meera Iyer");
    await send(deps, conv.id, "meera.iyer@example.com");
    await send(deps, conv.id, "3 years as a QA engineer");

    const rows = await db
      .select({ outcome: botDecisions.outcome, handled: decisionMessages.handled })
      .from(decisionMessages)
      .innerJoin(botDecisions, eq(botDecisions.id, decisionMessages.decisionId))
      .where(eq(botDecisions.conversationId, conv.id));
    expect(rows.filter((r) => r.outcome === "failed").length).toBeGreaterThan(0);
    expect(rows.filter((r) => r.outcome === "failed" && r.handled)).toEqual([]);
    expect(await db.$count(messages, and(eq(messages.conversationId, conv.id), eq(messages.status, "failed")))).toBe(0);
  });
});

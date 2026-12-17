// Polling backstop (PLAN.md §4): a poll restarts waiting messages when no
// live lease holds the conversation.

import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decisionMessages, messages } from "@/db/schema";
import type { ExtractRequest } from "@/lib/llm/extractor";
import { saveUserMessage } from "@/lib/pipeline/pipeline";
import { setupTestDb } from "../helpers";
import { fakeWriteReply, FakeExtractor, said, sleep, understood } from "../pipeline/fakes";
import { lease, world } from "../pipeline/setup";
import { apiFor, fakeKey, message, read } from "./client";

const db = setupTestDb();
const KEY = fakeKey();
const LEASE_SECONDS = 1;
const pastLease = () => sleep(LEASE_SECONDS * 1000 + 200);

afterEach(() => vi.restoreAllMocks());

const name = (req: ExtractRequest) => understood(req, { intents: ["lead_interest"] }, { name: said("Meera Iyer") });

async function userRows(conversationId: string) {
  return db.select().from(messages).where(and(eq(messages.conversationId, conversationId), eq(messages.role, "user")));
}
async function handledCount(messageId: number) {
  return db.$count(decisionMessages, and(eq(decisionMessages.messageId, messageId), eq(decisionMessages.handled, true)));
}

describe("a worker that died halfway", () => {
  it("before committing: its lease blocks polls until it runs out, then a poll handles the message once", async () => {
    const { conv } = await world(db);
    vi.spyOn(console, "error").mockImplementation(() => {});
    let crash = true;
    const extractor = new FakeExtractor((req) => {
      if (crash) throw new Error("worker process killed mid-turn");
      return name(req);
    });
    const api = apiFor(db, extractor, { leaseSeconds: LEASE_SECONDS });

    const sent = await read(api.send(conv.id, message("I'm Meera Iyer"), { key: KEY }));
    expect(sent.status).toBe(500); // the worker died; the message is saved
    const [m] = await userRows(conv.id);
    expect(m!.status).toBe("pending");
    expect((await lease(db, conv.id)).token).not.toBeNull(); // the dead worker's lease

    crash = false;
    const early = await read(api.poll(conv.id, "", { key: KEY }));
    expect(early.body).toMatchObject({ backstop: "busy", processing: true, pending: true });
    expect(extractor.calls).toHaveLength(1); // nobody touched it while the lease was live

    await pastLease();
    const late = await read(api.poll(conv.id, "", { key: KEY }));
    expect(late.status).toBe(200);
    expect(late.body).toMatchObject({ backstop: "ran", processing: false, pending: false });
    expect(late.body!.messages.map((x: { role: string; status: string }) => `${x.role}:${x.status}`)).toEqual(["user:processed", "bot:final"]);
    expect(await handledCount(m!.id)).toBe(1);
    expect((await lease(db, conv.id)).token).toBeNull();
  });

  it("after committing, before the reply was reworded: the template reply stands and nothing runs twice", async () => {
    const { conv } = await world(db);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const extractor = new FakeExtractor(name);
    const api = apiFor(db, extractor, {
      leaseSeconds: LEASE_SECONDS,
      writeReply: async () => {
        throw new Error("worker process killed while rewording");
      },
    });

    expect((await read(api.send(conv.id, message("I'm Meera Iyer"), { key: KEY }))).status).toBe(500);
    await pastLease();
    const after = await read(apiFor(db, extractor, { leaseSeconds: LEASE_SECONDS }).poll(conv.id, "", { key: KEY }));
    expect(after.body!.backstop).toBe("nothing_pending");
    expect(after.body!.messages.map((x: { role: string; status: string }) => `${x.role}:${x.status}`)).toEqual(["user:processed", "bot:template"]);
    expect(extractor.calls).toHaveLength(1);
  });
});

describe("no lease at all", () => {
  it("a message saved but never picked up is handled by the next poll", async () => {
    const { conv } = await world(db);
    const saved = await saveUserMessage(db, { conversationId: conv.id, clientMessageId: randomUUID(), body: "I'm Meera Iyer" });
    const api = apiFor(db, new FakeExtractor(name));
    const r = await read(api.poll(conv.id, "", { key: KEY }));
    expect(r.body!.backstop).toBe("ran");
    expect(await handledCount(saved.id)).toBe(1);
  });

  it("without a key the poll only reads, and says why", async () => {
    const { conv } = await world(db);
    await saveUserMessage(db, { conversationId: conv.id, clientMessageId: randomUUID(), body: "hi" });
    const extractor = new FakeExtractor(name);
    const api = apiFor(db, extractor);
    expect((await read(api.poll(conv.id))).body).toMatchObject({ backstop: "no_key", pending: true });
    expect((await read(api.poll(conv.id, "", { key: KEY, model: "some/other-model" }))).body).toMatchObject({ backstop: "model_not_allowed", pending: true });
    expect(extractor.calls).toHaveLength(0);
  });

  it("failed messages wait for the user to retry; a poll doesn't restart them", async () => {
    const { conv } = await world(db);
    const saved = await saveUserMessage(db, { conversationId: conv.id, clientMessageId: randomUUID(), body: "hi" });
    await db.update(messages).set({ status: "failed" }).where(eq(messages.id, saved.id));
    const extractor = new FakeExtractor(name);
    expect((await read(apiFor(db, extractor).poll(conv.id, "", { key: KEY }))).body!.backstop).toBe("nothing_pending");
    expect(extractor.calls).toHaveLength(0);
  });

  it("two polls at once: one does the work, the other leaves it, and the message is handled once", async () => {
    const { conv } = await world(db);
    const saved = await saveUserMessage(db, { conversationId: conv.id, clientMessageId: randomUUID(), body: "I'm Meera Iyer" });
    const extractor = new FakeExtractor(async (req) => {
      await sleep(150);
      return name(req);
    });
    const api = apiFor(db, extractor, { writeReply: fakeWriteReply });
    const [a, b] = await Promise.all([read(api.poll(conv.id, "", { key: KEY })), read(api.poll(conv.id, "", { key: KEY }))]);
    expect([a.body!.backstop, b.body!.backstop].sort()).toEqual(["busy", "ran"]);
    expect(extractor.calls).toHaveLength(1);
    expect(await handledCount(saved.id)).toBe(1);
  });

  it("if the poll's own run dies, it still returns the messages, and a later poll retries", async () => {
    const { conv } = await world(db);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const saved = await saveUserMessage(db, { conversationId: conv.id, clientMessageId: randomUUID(), body: "I'm Meera Iyer" });
    let crash = true;
    const api = apiFor(db, new FakeExtractor((req) => {
      if (crash) throw new Error(`boom with ${KEY}`);
      return name(req);
    }), { leaseSeconds: LEASE_SECONDS });

    const r = await read(api.poll(conv.id, "", { key: KEY }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ backstop: "crashed", pending: true });
    expect(r.text).not.toContain(KEY);
    expect(errors.mock.calls.flat().join("\n")).not.toContain(KEY);

    crash = false;
    await pastLease();
    expect((await read(api.poll(conv.id, "", { key: KEY }))).body!.backstop).toBe("ran");
    expect(await handledCount(saved.id)).toBe(1);
  });
});

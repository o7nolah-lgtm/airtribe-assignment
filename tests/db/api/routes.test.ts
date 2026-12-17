import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { contacts, enrollments, messages } from "@/db/schema";
import type { ExtractRequest } from "@/lib/llm/extractor";
import { setupTestDb } from "../helpers";
import { FakeExtractor, keyError, said, understood, years } from "../pipeline/fakes";
import { world } from "../pipeline/setup";
import { apiFor, fakeKey, message, read } from "./client";

const db = setupTestDb();
const KEY = fakeKey();

function readsDetails(req: ExtractRequest) {
  const t = req.messageText;
  if (t.includes("can't log in")) {
    return understood(req, {
      intents: ["support_issue"],
      issues: [{ category: "login", summary: "Can't log in to the portal", details: t, vague: false, claims_paid: false, program: null, match: "new", ticket: null }],
    });
  }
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

describe("POST /api/conversations: open a chat by phone", () => {
  it("creates the contact and a conversation, and reuses the contact for the same number written differently", async () => {
    const api = apiFor(db, new FakeExtractor(readsDetails));
    const first = await read(api.open({ phone: "98765 43210" }));
    expect(first.status).toBe(201);
    expect(first.body!.contact.phone).toBe("+919876543210");
    expect(first.body!.previous).toEqual([]);

    const second = await read(api.open({ phone: "+91 98765-43210" }));
    expect(second.status).toBe(201);
    expect(second.body!.contact.id).toBe(first.body!.contact.id);
    expect(second.body!.conversation.id).not.toBe(first.body!.conversation.id);
    expect(second.body!.previous.map((p: { id: string }) => p.id)).toEqual([first.body!.conversation.id]);
    expect(await db.$count(contacts)).toBe(1);
  });
});

describe("POST /api/conversations/:id/messages", () => {
  it("handles the message and returns the reply", async () => {
    const { conv } = await world(db);
    const api = apiFor(db, new FakeExtractor(readsDetails));
    const r = await read(api.send(conv.id, message("I'm Meera Iyer"), { key: KEY }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "done", reply: { body: expect.any(String), status: "final" } });
  });

  it("sending the same clientMessageId twice saves and handles it once", async () => {
    const { conv } = await world(db);
    const api = apiFor(db, new FakeExtractor(readsDetails));
    const m = message("I'm Meera Iyer");
    const a = await read(api.send(conv.id, m, { key: KEY }));
    const b = await read(api.send(conv.id, m, { key: KEY }));
    expect(b.body!.messageId).toBe(a.body!.messageId);
    expect(b.body!.status).toBe("done");
    expect(await db.$count(messages, eq(messages.role, "user"))).toBe(1);
    expect(await db.$count(messages, eq(messages.role, "bot"))).toBe(1);
  });

  it("a key error: status failed, no reply, and what to tell the user", async () => {
    const { conv } = await world(db);
    const api = apiFor(db, new FakeExtractor(() => keyError("no_credits")));
    const r = await read(api.send(conv.id, message("hi"), { key: KEY }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "failed", error: { kind: "no_credits", ui: { title: "Out of credits", offerFreeModel: true } } });
    expect(await db.$count(messages, eq(messages.role, "bot"))).toBe(0);
  });

  it("retrying a failed message with the same id handles it, without a duplicate", async () => {
    const { conv } = await world(db);
    let broke = true;
    const api = apiFor(db, new FakeExtractor((req) => (broke ? keyError("rate_limited") : readsDetails(req))));
    const m = message("I'm Meera Iyer");
    expect((await read(api.send(conv.id, m, { key: KEY }))).body!.status).toBe("failed");
    broke = false;
    const retry = await read(api.send(conv.id, m, { key: KEY }));
    expect(retry.body!.status).toBe("done");
    expect(await db.$count(messages, eq(messages.role, "user"))).toBe(1);
  });

  it("202 queued while another worker holds the conversation", async () => {
    const { conv } = await world(db);
    await db.execute(sql`UPDATE conversations SET lease_token = ${randomUUID()}, lease_until = now() + interval '60 seconds' WHERE id = ${conv.id}`);
    const api = apiFor(db, new FakeExtractor(readsDetails));
    const r = await read(api.send(conv.id, message("hi"), { key: KEY }));
    expect(r.status).toBe(202);
    expect(r.body).toEqual({ messageId: expect.any(Number), status: "queued" });
  });

  it("the free model is never offered to someone already on it", async () => {
    const { conv } = await world(db);
    const api = apiFor(db, new FakeExtractor(() => keyError("rate_limited")));
    const r = await read(api.send(conv.id, message("hi"), { key: KEY, model: "z-ai/glm-5.3:free" }));
    expect(r.body!.error.ui.offerFreeModel).toBe(false);
  });
});

describe("GET /api/conversations/:id: poll", () => {
  it("returns every message in order, or only those after a given id", async () => {
    const { conv } = await world(db);
    const api = apiFor(db, new FakeExtractor(readsDetails));
    const first = await read(api.send(conv.id, message("I'm Meera Iyer"), { key: KEY }));
    await api.send(conv.id, message("meera.iyer@example.com"), { key: KEY });

    const all = await read(api.poll(conv.id));
    expect(all.status).toBe(200);
    expect(all.body!.messages.map((m: { role: string }) => m.role)).toEqual(["user", "bot", "user", "bot"]);
    expect(all.body).toMatchObject({ processing: false, pending: false, conversation: { id: conv.id } });

    const later = await read(api.poll(conv.id, `?after=${first.body!.reply.id}`));
    expect(later.body!.messages.map((m: { body: string }) => m.body)[0]).toBe("meera.iyer@example.com");
    expect(later.body!.messages).toHaveLength(2);
  });

  it("a failed message says why", async () => {
    const { conv } = await world(db);
    const api = apiFor(db, new FakeExtractor(() => keyError("invalid_key")));
    await api.send(conv.id, message("hi"), { key: KEY });
    const r = await read(api.poll(conv.id));
    expect(r.body!.messages[0]).toMatchObject({ status: "failed", error: { kind: "invalid_key" } });
  });
});

describe("GET /api/conversations/:id/decisions", () => {
  it("every decision with the messages it tried and the reply it wrote", async () => {
    const { conv } = await world(db);
    let call = 0;
    const api = apiFor(db, new FakeExtractor((req) => (++call === 1 ? keyError("rate_limited") : readsDetails(req))));
    const m = message("I'm Meera Iyer");
    const failed = await read(api.send(conv.id, m, { key: KEY }));
    const done = await read(api.send(conv.id, m, { key: KEY }));

    const r = await read(api.decisions(conv.id));
    expect(r.status).toBe(200);
    const [d1, d2] = r.body!.decisions;
    expect(d1).toMatchObject({ outcome: "failed", messages: [{ messageId: failed.body!.messageId, handled: false }], replyMessageId: null });
    expect(d2).toMatchObject({ messages: [{ messageId: failed.body!.messageId, handled: true }], replyMessageId: done.body!.reply.id, rulesFired: expect.any(Array) });
  });
});

describe("GET /api/leads and /api/tickets", () => {
  it("list what the chat created, newest first, with program and contact", async () => {
    const { conv, contact, da } = await world(db);
    await db.insert(enrollments).values({ contactId: contact.id, programId: da.id, cohort: "DA-07" });
    const api = apiFor(db, new FakeExtractor(readsDetails));
    await api.send(conv.id, message(FULL_LEAD), { key: KEY });
    await api.send(conv.id, message("Also I can't log in to the portal"), { key: KEY });

    const leads = await read(api.leads());
    expect(leads.status).toBe(200);
    expect(leads.body!.leads).toEqual([expect.objectContaining({ fullName: "Meera Iyer", programName: "Product Management", status: "active", yearsExperience: 3 })]);
    expect((await read(api.leads("?status=withdrawn"))).body!.leads).toEqual([]);

    const tickets = await read(api.tickets());
    expect(tickets.status).toBe(200);
    expect(tickets.body!.tickets).toEqual([expect.objectContaining({ publicId: "TKT-1001", category: "login", verified: true, phone: contact.phone, status: "open" })]);
    expect((await read(api.tickets("?limit=1&offset=1"))).body!.tickets).toEqual([]);
  });

  it("empty lists are empty, not errors", async () => {
    const api = apiFor(db, new FakeExtractor(readsDetails));
    expect(await read(api.leads())).toMatchObject({ status: 200, body: { leads: [], limit: 100, offset: 0 } });
    expect(await read(api.tickets())).toMatchObject({ status: 200, body: { tickets: [] } });
  });
});


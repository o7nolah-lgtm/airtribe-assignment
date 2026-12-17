// What the chat screen reads: the conversation list, who the contact is
// (header and lead checklist), ticket ids and program names for the
// decision panel, and the key check behind "Test & save".

import { describe, expect, it } from "vitest";
import { contacts, enrollments } from "@/db/schema";
import { FREE_MODEL } from "@/lib/llm/config";
import { completion, fakeFetch } from "@/lib/llm/testing";
import { setupTestDb } from "../helpers";
import { FakeExtractor, said, understood, years } from "../pipeline/fakes";
import { world } from "../pipeline/setup";
import { apiFor, fakeKey, message, read } from "./client";

const db = setupTestDb();
const KEY = fakeKey();

const leadDetails = new FakeExtractor((req) => {
  const t = req.messageText;
  if (t.includes("double charged")) {
    return understood(req, {
      intents: ["support_issue"],
      issues: [{ category: "payment", summary: "Charged twice", details: t, vague: false, claims_paid: true, program: null, match: "new", ticket: null }],
    });
  }
  return understood(req, { intents: ["program_question"] }, {
    name: t.includes("Kavya Iyer") ? said("Kavya Iyer") : null,
    program: t.includes("PM") ? said("PM") : null,
    experience: t.includes("2 years") ? years(2, "2 years") : null,
  });
});

describe("GET /api/conversations", () => {
  it("lists chats with messages, most recent first, and hides empty ones", async () => {
    const { conv, contact } = await world(db);
    const api = apiFor(db, leadDetails);
    const other = await read(api.open({ phone: "98765 43210" })); // opened, never written in
    await api.send(conv.id, message("I'm Kavya Iyer"), { key: KEY });

    const r = await read(api.list());
    expect(r.status).toBe(200);
    expect(r.body!.conversations.map((c: { id: string }) => c.id)).toEqual([conv.id]);
    expect(r.body!.conversations[0]).toMatchObject({ contact: { id: contact.id, name: "Kavya Iyer" }, lastMessage: { role: "bot", failed: false } });
    expect(r.body!.conversations.some((c: { id: string }) => c.id === other.body!.conversation.id)).toBe(false);
  });

  it("include=<id> lists the open chat even before its first message", async () => {
    const api = apiFor(db, leadDetails);
    const opened = await read(api.open({ phone: "98765 43210" }));
    const id = opened.body!.conversation.id as string;
    const r = await read(api.list(`?include=${id}`));
    expect(r.body!.conversations).toEqual([
      expect.objectContaining({ id, contact: expect.objectContaining({ phone: "+919876543210" }), lastMessage: null }),
    ]);
    expect((await read(api.list("?include=not-a-uuid"))).status).toBe(400);
  });

  it("a bad limit is a clear 400", async () => {
    const r = await read(apiFor(db, leadDetails).list("?limit=0"));
    expect(r.status).toBe(400);
    expect(r.body!.error.message).toMatch(/^limit: /);
  });
});

describe("GET /api/conversations/:id: the contact", () => {
  it("carries what the header and the lead checklist need", async () => {
    const { conv, contact, pm, da } = await world(db);
    await db.insert(enrollments).values({ contactId: contact.id, programId: da.id, cohort: "Cohort 12" });
    const api = apiFor(db, leadDetails);
    await api.send(conv.id, message("hi I'm Kavya Iyer, tell me about PM"), { key: KEY });

    const r = await read(api.poll(conv.id));
    expect(r.body!.contact).toMatchObject({
      id: contact.id,
      name: "Kavya Iyer",
      phone: contact.phone,
      email: null,
      interestedProgram: { id: pm.id, name: "Product Management" },
      notInterested: false,
      enrollments: [{ programId: da.id, programName: "Data Analytics", cohort: "Cohort 12" }],
      leads: [],
    });
  });

  it("says when they opted out", async () => {
    const { conv, contact } = await world(db);
    await db.update(contacts).set({ notInterestedAt: new Date() });
    const r = await read(apiFor(db, leadDetails).poll(conv.id));
    expect(r.body!.contact).toMatchObject({ id: contact.id, notInterested: true });
  });
});

describe("GET /api/conversations/:id/decisions: names for the panel", () => {
  it("each decision lists the tickets it created; programs come with names", async () => {
    const { conv, pm } = await world(db);
    const api = apiFor(db, leadDetails);
    await api.send(conv.id, message("I was double charged"), { key: KEY });
    const r = await read(api.decisions(conv.id));
    expect(r.body!.decisions[0].tickets).toEqual([{ issueIndex: 0, publicId: expect.stringMatching(/^TKT-\d+$/) }]);
    expect(r.body!.programs).toContainEqual({ id: pm.id, name: "Product Management" });
  });
});

describe("POST /api/key/test", () => {
  const keyInfo = { status: 200, body: { data: { label: "test", limit_remaining: 4.2, usage: 0.8 } } };

  it("checks the key, then one tiny call to the chosen model", async () => {
    const fetch = fakeFetch(keyInfo, completion({ ok: true }, { model: FREE_MODEL }));
    const r = await read(apiFor(db, leadDetails, { fetch }).testKey({ key: KEY, model: FREE_MODEL }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, steps: { key: true, model: true }, model: { id: FREE_MODEL, label: "Nemotron 3.5" }, limitRemaining: 4.2 });
    expect(fetch.calls.map((c) => c.url)).toEqual(["https://openrouter.ai/api/v1/key", "https://openrouter.ai/api/v1/chat/completions"]);
    expect(fetch.calls[1]!.body).toMatchObject({ model: FREE_MODEL });
  });

  it("an invalid key stops at step one; the key is never in the answer", async () => {
    const fetch = fakeFetch({ status: 401, body: { error: { code: 401, message: `bad key ${KEY}` } } });
    const r = await read(apiFor(db, leadDetails, { fetch }).testKey({ key: KEY }));
    expect(r.body).toMatchObject({ ok: false, steps: { key: false, model: false }, error: { kind: "invalid_key", ui: { title: "That key didn't work" } } });
    expect(fetch.calls).toHaveLength(1);
    expect(r.text).not.toContain(KEY);
  });

  it("no credits for the model: offers the free one, but not to someone already on it", async () => {
    const noCredits = { status: 402, body: { error: { code: 402, message: "Insufficient credits" } } };
    const paid = await read(apiFor(db, leadDetails, { fetch: fakeFetch(keyInfo, noCredits) }).testKey({ key: KEY }));
    expect(paid.body).toMatchObject({ ok: false, steps: { key: true, model: false }, error: { kind: "no_credits", ui: { offerFreeModel: true } } });
    const free = await read(apiFor(db, leadDetails, { fetch: fakeFetch(keyInfo, noCredits) }).testKey({ key: KEY, model: FREE_MODEL }));
    expect(free.body!.error.ui.offerFreeModel).toBe(false);
  });

  it("no key, or a model not in our list: a clear 4xx, and nothing is called", async () => {
    const fetch = fakeFetch();
    const api = apiFor(db, leadDetails, { fetch });
    expect((await read(api.testKey({ key: null }))).status).toBe(401);
    const bad = await read(api.testKey({ key: KEY, model: "someone/else" }));
    expect(bad.status).toBe(400);
    expect(bad.body!.error.code).toBe("model_not_allowed");
    expect(fetch.calls).toHaveLength(0);
  });
});

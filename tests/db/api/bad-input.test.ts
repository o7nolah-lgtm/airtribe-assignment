// Bad input gets a clear 4xx error that says what to fix, never a crash:
// no 500, nothing logged as an error, and nothing half-saved.

import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { contacts, messages } from "@/db/schema";
import { setupTestDb } from "../helpers";
import { FakeExtractor, said, understood } from "../pipeline/fakes";
import { world } from "../pipeline/setup";
import { apiFor, fakeKey, message, read } from "./client";

const db = setupTestDb();
const KEY = fakeKey();
const api = () => apiFor(db, new FakeExtractor((req) => understood(req, { intents: ["greeting"] }, { name: req.messageText.includes("Meera") ? said("Meera Iyer") : null })));

let errors: MockInstance;
beforeEach(() => {
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

type Case = [string, () => Promise<Response>, number, string];

async function expectClearError(run: () => Promise<Response>, status: number, code: string) {
  const r = await read(run());
  expect(r.status).toBe(status);
  expect(r.body!.error.code).toBe(code);
  expect(typeof r.body!.error.message).toBe("string");
  expect(r.body!.error.message.length).toBeGreaterThan(5);
  expect(errors).not.toHaveBeenCalled(); // handled, not a crash
  return r;
}

describe("POST /api/conversations", () => {
  const big = JSON.stringify({ phone: "9".repeat(20_000) });
  const cases: Case[] = [
    ["not JSON", () => api().open(null, { raw: "phone=98765" }), 400, "bad_json"],
    ["empty body", () => api().open(null, { raw: "" }), 400, "bad_json"],
    ["JSON null", () => api().open(null), 400, "invalid_input"],
    ["an array", () => api().open([]), 400, "invalid_input"],
    ["no phone", () => api().open({}), 400, "invalid_input"],
    ["phone as a number", () => api().open({ phone: 9876543210 }), 400, "invalid_input"],
    ["phone too long", () => api().open({ phone: "9".repeat(40) }), 400, "invalid_input"],
    ["not a phone number", () => api().open({ phone: "123" }), 400, "invalid_phone"],
    ["letters", () => api().open({ phone: "call me maybe" }), 400, "invalid_phone"],
    ["a null character", () => api().open({ phone: "98765\u000043210" }), 400, "invalid_phone"],
    ["an unknown field", () => api().open({ phone: "9876543210", admin: true }), 400, "invalid_input"],
    ["body over 16 KB", () => api().open(null, { raw: big }), 413, "body_too_large"],
  ];
  it.each(cases)("%s", async (_name, run, status, code) => {
    await expectClearError(run, status, code);
    expect(await db.$count(contacts)).toBe(0);
  });

  it("says which field is wrong", async () => {
    const r = await expectClearError(() => api().open({ phone: 9876543210 }), 400, "invalid_input");
    expect(r.body!.error.message).toMatch(/^phone: /);
  });

  it("says what to send when there's neither a phone nor newVisitor", async () => {
    const r = await expectClearError(() => api().open({}), 400, "invalid_input");
    expect(r.body!.error.message).toMatch(/Send a phone, or newVisitor: true/);
  });

  it("refuses a phone and newVisitor together", async () => {
    await expectClearError(() => api().open({ phone: "+919876543210", newVisitor: true }), 400, "invalid_input");
    expect(await db.$count(contacts)).toBe(0);
  });
});

describe("POST /api/conversations/:id/messages", () => {
  const ok = () => message("hello");
  const cases = (convId: string): Case[] => [
    ["conversation id not a UUID", () => api().send("nope", ok(), { key: KEY }), 400, "invalid_input"],
    ["conversation that doesn't exist", () => api().send(randomUUID(), ok(), { key: KEY }), 404, "not_found"],
    ["no key", () => api().send(convId, ok(), { key: null }), 401, "no_key"],
    ["a blank key", () => api().send(convId, ok(), { key: "   " }), 401, "no_key"],
    ["a model not in our list", () => api().send(convId, ok(), { key: KEY, model: "openai/some-other-model" }), 400, "model_not_allowed"],
    ["not JSON", () => api().send(convId, null, { key: KEY, raw: "hello" }), 400, "bad_json"],
    ["no body field", () => api().send(convId, { clientMessageId: randomUUID() }, { key: KEY }), 400, "invalid_input"],
    ["body only spaces", () => api().send(convId, message("  \n\t "), { key: KEY }), 400, "invalid_input"],
    ["body too long", () => api().send(convId, message("a".repeat(2_001)), { key: KEY }), 400, "invalid_input"],
    ["body as a number", () => api().send(convId, { clientMessageId: randomUUID(), body: 42 }, { key: KEY }), 400, "invalid_input"],
    ["body with a null character", () => api().send(convId, message("hi\u0000there"), { key: KEY }), 400, "invalid_input"],
    ["no clientMessageId", () => api().send(convId, { body: "hello" }, { key: KEY }), 400, "invalid_input"],
    ["clientMessageId not a UUID", () => api().send(convId, { clientMessageId: "msg-1", body: "hello" }, { key: KEY }), 400, "invalid_input"],
    ["an unknown field", () => api().send(convId, { ...ok(), role: "bot" }, { key: KEY }), 400, "invalid_input"],
    ["body over 16 KB", () => api().send(convId, null, { key: KEY, raw: JSON.stringify(message("a".repeat(20_000))) }), 413, "body_too_large"],
  ];

  it("each bad request gets its own clear error, and nothing is saved", async () => {
    const { conv } = await world(db);
    for (const [name, run, status, code] of cases(conv.id)) {
      errors.mockClear();
      await expectClearError(run, status, code).catch((e: Error) => {
        throw new Error(`${name}: ${e.message}`);
      });
    }
    expect(await db.$count(messages)).toBe(0);
  });

  it("the same clientMessageId with different text is a conflict, not a silent drop", async () => {
    const { conv } = await world(db);
    const id = randomUUID();
    expect((await read(api().send(conv.id, message("I'm Meera Iyer", id), { key: KEY }))).status).toBe(200);
    const r = await expectClearError(() => api().send(conv.id, message("something else", id), { key: KEY }), 409, "client_message_id_reused");
    expect(r.body!.error.messageId).toEqual(expect.any(Number));
    // The same text again is still a safe retry.
    expect((await read(api().send(conv.id, message("I'm Meera Iyer", id), { key: KEY }))).status).toBe(200);
  });

  it("odd but valid text is accepted: emoji, scripts, a lone surrogate", async () => {
    const { conv } = await world(db);
    for (const body of ["नमस्ते 🙏", "வணக்கம்", "a\uD800b", "<script>alert(1)</script>"]) {
      const r = await read(api().send(conv.id, message(body), { key: KEY }));
      expect(r.status, body).toBe(200);
    }
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("GET /api/conversations/:id", () => {
  const cases = (convId: string): Case[] => [
    ["id not a UUID", () => api().poll("1 OR 1=1"), 400, "invalid_input"],
    ["conversation that doesn't exist", () => api().poll(randomUUID()), 404, "not_found"],
    ["after not a number", () => api().poll(convId, "?after=abc"), 400, "invalid_input"],
    ["after negative", () => api().poll(convId, "?after=-1"), 400, "invalid_input"],
    ["after a fraction", () => api().poll(convId, "?after=1.5"), 400, "invalid_input"],
    ["after past the largest id", () => api().poll(convId, "?after=99999999999999999999"), 400, "invalid_input"],
    ["an unknown parameter", () => api().poll(convId, "?since=3"), 400, "invalid_input"],
  ];
  it("each gets a clear error", async () => {
    const { conv } = await world(db);
    for (const [name, run, status, code] of cases(conv.id)) {
      errors.mockClear();
      await expectClearError(run, status, code).catch((e: Error) => {
        throw new Error(`${name}: ${e.message}`);
      });
    }
  });
});

describe("GET /api/conversations/:id/decisions", () => {
  it("bad and unknown ids", async () => {
    await expectClearError(() => api().decisions("x"), 400, "invalid_input");
    await expectClearError(() => api().decisions(randomUUID()), 404, "not_found");
  });
});

describe("GET /api/leads and /api/tickets", () => {
  const queries: [string, string][] = [
    ["limit 0", "?limit=0"],
    ["limit over 200", "?limit=201"],
    ["limit not a number", "?limit=ten"],
    ["offset negative", "?offset=-5"],
    ["offset far too large", "?offset=99999999999999999999"],
    ["an unknown status", "?status=deleted"],
    ["an unknown parameter", "?sort=name"],
  ];
  it.each(queries)("leads: %s", async (_name, q) => {
    await expectClearError(() => api().leads(q), 400, "invalid_input");
  });
  it.each(queries)("tickets: %s", async (_name, q) => {
    await expectClearError(() => api().tickets(q), 400, "invalid_input");
  });
});


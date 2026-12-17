// The OpenRouter key comes in a header and is used for that request only.
// It must never reach the database, a log line or an error, whatever
// happens: a normal turn, OpenRouter errors that echo it, a network error
// that echoes the Authorization header, broken model output, a crash, or
// the user pasting it into the chat.
//
// These run the real extractor and reply writer; only fetch is fake.

import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { OpenRouterExtractor } from "@/lib/llm/extractor";
import type { FetchLike } from "@/lib/llm/openrouter";
import { writeReply } from "@/lib/llm/reply";
import { setupTestDb } from "../helpers";
import { FakeExtractor } from "../pipeline/fakes";
import { world } from "../pipeline/setup";
import { apiFor, fakeKey, message, read } from "./client";

const db = setupTestDb();
const KEY = fakeKey();

// ─── A fake OpenRouter ────────────────────────────────────────────────────────

type Sent = { url: string; headers: Record<string, string>; body: string };
type Mode = "ok" | "echo_401" | "echo_network" | "echo_bad_output" | "echo_user_message";

function fakeOpenRouter(mode: () => Mode) {
  const sent: Sent[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    const body = String(init.body ?? "");
    sent.push({ url, headers: init.headers as Record<string, string>, body });
    const call = JSON.parse(body) as { response_format: { json_schema: { name: string } }; messages: { content: string }[] };
    const isReply = call.response_format.json_schema.name === "reply";
    const m = mode();
    if (m === "echo_401") return Response.json({ error: { code: 401, message: `Invalid key ${KEY} (Bearer ${KEY})` } }, { status: 401 });
    if (m === "echo_network") throw new TypeError(`fetch failed: header Authorization: Bearer ${KEY}`);
    const content =
      m === "echo_bad_output" ? `I can't do that with key ${KEY}`
      : isReply ? JSON.stringify({ reply: m === "echo_user_message" ? `You said: ${call.messages.at(-1)!.content}` : "Hi. How can I help you today?" })
      : JSON.stringify({
          language: "English", intents: ["greeting"], wrong_fields: [], refused_fields: [], program_change: null, issues: [],
          details: { name: null, email: null, experience: null, job_role: null, program: null },
        });
    return Response.json({ model: "anthropic/claude-haiku-5.5", choices: [{ finish_reason: "stop", message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0 } });
  };
  return { fetchFn, sent };
}

// ─── Where the key must never be ──────────────────────────────────────────────

let consoleSpies: MockInstance[] = [];
beforeEach(() => {
  consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
});
afterEach(() => vi.restoreAllMocks());

async function everyRowAsText(): Promise<string> {
  const tables = await db.execute<{ t: string }>(sql`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`);
  expect(tables.rows.length).toBeGreaterThan(5);
  const parts: string[] = [];
  for (const { t } of tables.rows) {
    const r = await db.execute<{ row: string }>(sql`SELECT x::text AS row FROM ${sql.identifier(t)} x`);
    parts.push(...r.rows.map((x) => x.row));
  }
  return parts.join("\n");
}

const logged = () => consoleSpies.flatMap((s) => s.mock.calls.flat()).map(String).join("\n");

async function expectKeyNowhere(responses: string[]) {
  const secret = KEY.slice("sk-or-v1-".length); // the part that identifies it
  const dump = await everyRowAsText();
  expect(dump.length).toBeGreaterThan(0);
  expect(dump).not.toContain(secret);
  expect(logged()).not.toContain(secret);
  for (const r of responses) expect(r).not.toContain(secret);
}

function realApi(mode: () => Mode) {
  const openRouter = fakeOpenRouter(mode);
  const api = apiFor(db, new OpenRouterExtractor(undefined, openRouter.fetchFn), {
    writeReply: (req) => writeReply({ ...req, fetch: openRouter.fetchFn }),
  });
  return { api, sent: openRouter.sent };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("the key reaches OpenRouter in the Authorization header, and nowhere else", () => {
  it("a normal turn: sent only as Bearer, never in a prompt, never stored or logged", async () => {
    const { conv } = await world(db);
    const { api, sent } = realApi(() => "ok");
    const r = await read(api.send(conv.id, message("hello"), { key: KEY }));
    expect(r.body).toMatchObject({ status: "done" });

    expect(sent.length).toBe(2); // extraction and reply
    for (const s of sent) {
      expect(s.headers.Authorization).toBe(`Bearer ${KEY}`);
      expect(s.body).not.toContain(KEY);
    }
    const polled = await read(api.poll(conv.id, "", { key: KEY }));
    const decisions = await read(api.decisions(conv.id));
    await expectKeyNowhere([r.text, polled.text, decisions.text]);
  });
});

describe("errors that echo the key", () => {
  it.each<[Mode, string]>([
    ["echo_401", "invalid_key"],
    ["echo_network", "network"],
    ["echo_bad_output", "bad_output"],
  ])("%s: the decision log, the response and the logs are redacted", async (mode, kind) => {
    const { conv } = await world(db);
    const { api } = realApi(() => mode);
    const r = await read(api.send(conv.id, message("hello"), { key: KEY }));
    expect(r.status).toBe(200);
    const decisions = await read(api.decisions(conv.id));
    expect(decisions.body!.decisions[0].error).toMatch(new RegExp(`^${kind}:`));
    expect(decisions.text).toContain("[redacted]");
    await expectKeyNowhere([r.text, decisions.text, (await read(api.poll(conv.id))).text]);
  });

  it("a crash whose message holds the key: a plain 500, and the log is redacted", async () => {
    const { conv } = await world(db);
    const api = apiFor(db, new FakeExtractor(() => {
      throw new Error(`exploded while using ${KEY}`);
    }));
    const r = await read(api.send(conv.id, message("hello"), { key: KEY }));
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: { code: "internal", message: "Something went wrong on our side. Try again." } });
    expect(logged()).toContain("[redacted]");
    await expectKeyNowhere([r.text]);
  });
});

describe("the user pastes their key into the chat", () => {
  it("it is redacted before the message is saved, so no prompt, row or log ever holds it", async () => {
    const { conv } = await world(db);
    const { api, sent } = realApi(() => "echo_user_message");
    const r = await read(api.send(conv.id, message(`is this my key? ${KEY}`), { key: KEY }));
    expect(r.status).toBe(200);
    for (const s of sent) expect(s.body).not.toContain(KEY.slice(9));
    const polled = await read(api.poll(conv.id));
    expect(polled.body!.messages[0].body).toBe("is this my key? [redacted]");
    await expectKeyNowhere([r.text, polled.text, (await read(api.decisions(conv.id))).text]);
  });

  it("a different key-shaped string is redacted too", async () => {
    const { conv } = await world(db);
    const other = fakeKey();
    const { api } = realApi(() => "ok");
    await api.send(conv.id, message(`old key ${other}`), { key: KEY });
    const polled = await read(api.poll(conv.id));
    expect(polled.body!.messages[0].body).toBe("old key [redacted]");
  });
});

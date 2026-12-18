import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { MODELS } from "./config";
import { isKeyError, LlmError, userMessage } from "./errors";
import { extractionSchema } from "./extraction-prompt";
import { callStructured, checkKey, jsonSchemaFor, sameModel, testModel } from "./openrouter";
import { completion, FAKE_KEY, fakeFetch, type FakeAnswer } from "./testing";

const schema = z.object({ answer: z.string() });

const call = (fetch: ReturnType<typeof fakeFetch>, over: Partial<Parameters<typeof callStructured>[0]> = {}) =>
  callStructured({
    key: FAKE_KEY,
    model: "anthropic/claude-haiku-5.5",
    messages: [{ role: "user", content: "hi" }],
    schemaName: "test",
    schema,
    maxTokens: 100,
    timeoutMs: 1_000,
    fetch,
    ...over,
  });

const failure = async (p: Promise<unknown>): Promise<LlmError> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof LlmError) return e;
    throw e;
  }
  throw new Error("expected the call to fail");
};

describe("callStructured: the request", () => {
  it("asks for strict JSON-schema output, only from providers that support it, with a token cap", async () => {
    const fetch = fakeFetch(completion({ answer: "ok" }));
    await call(fetch);
    const [req] = fetch.calls;
    expect(req!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(req!.method).toBe("POST");
    expect(req!.headers.Authorization).toBe(`Bearer ${FAKE_KEY}`);
    expect(req!.body).toMatchObject({
      model: "anthropic/claude-haiku-5.5",
      max_tokens: 100,
      provider: { require_parameters: true },
      response_format: { type: "json_schema", json_schema: { name: "test", strict: true } },
    });
  });

  // With require_parameters, a parameter the model doesn't take rules out
  // every provider: OpenRouter answers 404 "No endpoints found that can
  // handle the requested parameters". Haiku 5.5 and GPT-6 Luna don't take
  // temperature (checked against OpenRouter, December 2026).
  it.each([
    ["anthropic/claude-haiku-5.5", false],
    ["openai/gpt-6-luna", false],
    ["nvidia/nemotron-3.5-super-vl:free", true],
  ])("%s: temperature 0 sent only if the model takes it (%s)", async (model, takesIt) => {
    const fetch = fakeFetch(completion({ answer: "ok" }, { model }));
    await call(fetch, { model });
    const body = fetch.calls[0]!.body as Record<string, unknown>;
    expect("temperature" in body).toBe(takesIt);
    if (takesIt) expect(body.temperature).toBe(0);
  });

  // Measured on a real extraction (December 2026): GPT-6 Luna reasons by
  // default (64–83 hidden tokens, ~3 s; minimal: 0, ~1.6 s). GLM 5.3 free
  // reasons ~730 tokens of the 1,000 cap and can't turn it off (400
  // "Reasoning is mandatory"); minimal: 0. It was dropped for 429s. Nemotron
  // free reasons 490–1,000 tokens (it hit the cap); minimal doesn't stop it,
  // none does (0, ~2.8 s). Haiku 5.5 doesn't reason by default.
  it.each([
    ["anthropic/claude-haiku-5.5", undefined],
    ["openai/gpt-6-luna", { effort: "minimal" }],
    ["nvidia/nemotron-3.5-super-vl:free", { effort: "none" }],
  ])("%s: reasoning %j", async (model, reasoning) => {
    const fetch = fakeFetch(completion({ answer: "ok" }, { model }));
    await call(fetch, { model });
    expect((fetch.calls[0]!.body as Record<string, unknown>).reasoning).toEqual(reasoning);
  });

  it("the popup says what each model is for, and only the free one is less accurate", () => {
    expect(MODELS.map((m) => [m.tier, m.blurb])).toEqual([
      ["default", "best replies"],
      ["backup", "paid backup"], // same price as Haiku, so never "cheapest"
      ["free", "free and less accurate"],
    ]);
  });

  it("every model in our list says whether it takes temperature", () => {
    for (const m of MODELS) expect(typeof m.temperature, m.id).toBe("boolean");
  });

  it("the key goes only in the Authorization header", async () => {
    const fetch = fakeFetch(completion({ answer: "ok" }));
    await call(fetch);
    expect(JSON.stringify(fetch.calls[0]!.body)).not.toContain(FAKE_KEY);
    expect(fetch.calls[0]!.url).not.toContain(FAKE_KEY);
  });

  it("the extraction schema is strict: every object closed, every property required", () => {
    const problems: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${path}[${i}]`));
      if (typeof node !== "object" || node === null) return;
      const o = node as Record<string, unknown>;
      if (o.type === "object") {
        if (o.additionalProperties !== false) problems.push(`${path}: additionalProperties`);
        const props = Object.keys((o.properties as object) ?? {});
        const required = (o.required as string[]) ?? [];
        for (const p of props) if (!required.includes(p)) problems.push(`${path}.${p}: not required`);
      }
      for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`);
    };
    walk(jsonSchemaFor(extractionSchema), "$");
    expect(problems).toEqual([]);
  });

  // Anthropic refuses a structured-output schema with more than 16
  // parameters that are nullable or a union (400 "Schemas contains too many
  // parameters with union types"), on every provider. At 18 every Haiku 5.5
  // extraction failed.
  it("the extraction schema has at most 16 nullable or union-typed parameters (Anthropic's limit)", () => {
    const unions: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (typeof node !== "object" || node === null) return;
      const o = node as Record<string, unknown>;
      if (Array.isArray(o.type) || o.anyOf || o.oneOf) unions.push(path);
      for (const [k, v] of Object.entries((o.properties as object) ?? {})) walk(v, `${path}.${k}`);
      if (o.items) walk(o.items, `${path}[]`);
      for (const v of [...((o.anyOf as unknown[]) ?? []), ...((o.oneOf as unknown[]) ?? [])]) walk(v, path);
    };
    walk(jsonSchemaFor(extractionSchema), "$");
    expect(unions.length, unions.join("\n")).toBeLessThanOrEqual(16);
  });});

describe("callStructured: the answer", () => {
  it("returns the parsed value, the raw text, the served model, tokens and latency", async () => {
    const r = await call(fakeFetch(completion({ answer: "ok" }, { model: "anthropic/claude-haiku-5.5-20261007" })));
    expect(r.value).toEqual({ answer: "ok" });
    expect(r.raw).toBe('{"answer":"ok"}');
    expect(r.model).toBe("anthropic/claude-haiku-5.5-20261007");
    expect([r.tokensIn, r.tokensOut]).toEqual([1200, 150]);
    expect(r.cost).toBe(0.000675);
    expect(r.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("cost is null when OpenRouter doesn't report it", async () => {
    const answer = completion({ answer: "ok" });
    answer.body.usage = { prompt_tokens: 10, completion_tokens: 5 } as typeof answer.body.usage;
    const r = await call(fakeFetch(answer));
    expect(r.cost).toBeNull();
  });

  it("asks for exactly one model: no fallback list, no auto routing", async () => {
    const fetch = fakeFetch(completion({ answer: "ok" }));
    await call(fetch, { model: "z-ai/glm-5.3:free" });
    const body = fetch.calls[0]!.body as Record<string, unknown>;
    expect(body.model).toBe("z-ai/glm-5.3:free");
    expect(body).not.toHaveProperty("models");
    expect(body).not.toHaveProperty("route");
  });

  it.each([
    ["not JSON", completion("Sure! Here you go")],
    ["the wrong shape", completion({ answer: 42 })],
    ["cut off by the token cap", completion('{"answer": "o', { finish_reason: "length" })],
    ["no choices", { status: 200, body: { choices: [] } }],
  ] as [string, FakeAnswer][])("rejects output that is %s as bad_output", async (_why, answer) => {
    const e = await failure(call(fakeFetch(answer)));
    expect(e.kind).toBe("bad_output");
  });

  it("keeps the raw output of a bad answer for the decision log", async () => {
    const e = await failure(call(fakeFetch(completion("Sure! Here you go"))));
    expect(e.raw).toBe("Sure! Here you go");
  });
});

describe("callStructured: errors, told apart", () => {
  it.each([
    [401, "invalid_key", true],
    [402, "no_credits", true],
    [403, "no_model_access", true],
    [404, "no_model_access", true],
    [429, "rate_limited", true],
    [408, "timeout", false],
    [400, "bad_request", false],
    [500, "upstream", false],
    [502, "upstream", false],
    [503, "upstream", false],
  ] as const)("HTTP %i → %s (key error: %s)", async (status, kind, keyError) => {
    const e = await failure(call(fakeFetch({ status, body: { error: { code: status, message: "nope" } } })));
    expect(e.kind).toBe(kind);
    expect(e.status).toBe(status);
    expect(isKeyError(e)).toBe(keyError);
  });

  it("reads an error inside a 200 response", async () => {
    const e = await failure(call(fakeFetch({ status: 200, body: { error: { code: 402, message: "Insufficient credits" } } })));
    expect(e.kind).toBe("no_credits");
  });

  it("times out", async () => {
    const e = await failure(call(fakeFetch({ hang: true }), { timeoutMs: 30 }));
    expect(e.kind).toBe("timeout");
  });

  it("network failure", async () => {
    const e = await failure(call(fakeFetch({ throws: new TypeError("fetch failed") })));
    expect(e.kind).toBe("network");
  });

  it("no key: fails without calling OpenRouter", async () => {
    const fetch = fakeFetch();
    const e = await failure(call(fetch, { key: "" }));
    expect(e.kind).toBe("no_key");
    expect(fetch.calls).toHaveLength(0);
  });

  it("each key error has its own message; the free model is offered where it helps", () => {
    expect(userMessage("invalid_key")).toMatchObject({ offerFreeModel: false });
    expect(userMessage("no_credits")).toMatchObject({ title: "Out of credits", offerFreeModel: true });
    expect(userMessage("no_model_access")).toMatchObject({ offerFreeModel: true });
    expect(userMessage("rate_limited")).toMatchObject({ offerFreeModel: true });
    const titles = (["invalid_key", "no_credits", "no_model_access", "rate_limited"] as const).map((k) => userMessage(k).title);
    expect(new Set(titles).size).toBe(4);
  });
});

describe("checkKey and testModel ('Test & save')", () => {
  it("checks the key with GET /key", async () => {
    const fetch = fakeFetch({ status: 200, body: { data: { label: "my key", limit_remaining: 4.5, usage: 0.37 } } });
    expect(await checkKey(FAKE_KEY, fetch)).toEqual({ label: "my key", limitRemaining: 4.5, usage: 0.37 });
    expect(fetch.calls[0]).toMatchObject({ url: "https://openrouter.ai/api/v1/key", method: "GET" });
  });

  it("an invalid key is invalid_key", async () => {
    const e = await failure(checkKey(FAKE_KEY, fakeFetch({ status: 401, body: { error: { code: 401, message: "No auth" } } })));
    expect(e.kind).toBe("invalid_key");
  });

  it("makes one tiny structured-output call to the chosen model", async () => {
    const fetch = fakeFetch(completion({ ok: true }));
    await testModel(FAKE_KEY, "openai/gpt-6-luna", fetch);
    expect(fetch.calls[0]!.body).toMatchObject({ model: "openai/gpt-6-luna", max_tokens: 20, response_format: { type: "json_schema" } });
  });
});

// ─── The key never appears in logs or errors ──────────────────────────────────

describe("the key never appears in logs or errors", () => {
  const logged: string[] = [];
  beforeEach(() => {
    logged.length = 0;
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      });
    }
  });
  afterEach(() => vi.restoreAllMocks());

  // Answers that echo the key back, the way a careless proxy or SDK might.
  const echoes: [string, FakeAnswer][] = [
    ["401 body", { status: 401, body: { error: { code: 401, message: `Invalid key ${FAKE_KEY}` } } }],
    ["429 body with a header dump", { status: 429, body: { error: { code: 429, message: `Authorization: Bearer ${FAKE_KEY}` } } }],
    ["500 plain text", { status: 500, body: `upstream failed for ${FAKE_KEY}` }],
    ["error inside a 200", { status: 200, body: { error: { code: 402, message: `no credits on ${FAKE_KEY}` } } }],
    ["network error message", { throws: new Error(`connect failed, headers: Bearer ${FAKE_KEY}`) }],
    ["model output", completion(`my key is ${FAKE_KEY}`)],
    ["a key-shaped string that isn't this key", completion("sk-or-v1-ffffffffffffffffffffffffffffffff")],
  ];

  it("valid output that holds the key: the raw text for the decision log is redacted", async () => {
    const r = await call(fakeFetch(completion({ answer: `here: ${FAKE_KEY}` })));
    expect(r.raw).not.toContain(FAKE_KEY);
    expect(r.raw).toContain("[redacted]");
  });

  it.each(echoes)("%s", async (_case, answer) => {
    const e = await failure(call(fakeFetch(answer)));
    const everything = [e.message, e.stack ?? "", String(e), JSON.stringify(e), e.raw ?? "", ...logged].join("\n");
    expect(everything).not.toContain(FAKE_KEY);
    expect(everything).not.toMatch(/sk-or-v1-[0-9a-f]{16}/);
  });
});

describe("sameModel: did OpenRouter answer with the model we asked for?", () => {
  it.each([
    ["anthropic/claude-haiku-5.5", "anthropic/claude-haiku-5.5", true],
    ["anthropic/claude-haiku-5.5", "anthropic/claude-haiku-5.5-20261007", true],
    ["z-ai/glm-5.3:free", "z-ai/glm-5.3", true],
    ["z-ai/glm-5.3:free", "z-ai/glm-5.3:free", true],
    ["anthropic/claude-haiku-5.5", "anthropic/claude-sonnet-5.5", false],
    ["z-ai/glm-5.3:free", "z-ai/glm-5.3-prime", false],
    ["openai/gpt-6-luna", "openai/gpt-6-luna-pro", false],
  ])("%s answered by %s → %s", (asked, served, same) => {
    expect(sameModel(asked, served)).toBe(same);
  });
});

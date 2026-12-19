// The OpenRouter client: one structured-output call, and the key check.
// No retries and no model fallback: the caller decides what an error means.

import { z } from "zod";
import { CALLS, OPENROUTER_BASE_URL, reasoningFor, takesTemperature } from "./config";
import { kindForStatus, LlmError, type LlmErrorKind } from "./errors";
import { logLlm } from "./log";
import { redact } from "./redact";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type StructuredCall<T> = {
  key: string;
  model: string;
  messages: ChatMessage[];
  schemaName: string;
  schema: z.ZodType<T>;
  maxTokens: number;
  timeoutMs: number;
  fetch?: FetchLike;
};

export type CallResult<T> = {
  value: T;
  raw: string; //            the model's text, for the decision log
  model: string; //          the model that actually answered
  latencyMs: number;
  tokensIn: number | null;
  tokensOut: number | null;
  cost: number | null; //    USD, as OpenRouter reports it
};

// Strict JSON schema from the Zod schema, so the two can't drift apart.
export function jsonSchemaFor(schema: z.ZodType): Record<string, unknown> {
  const out = z.toJSONSchema(schema, { io: "output" }) as Record<string, unknown>;
  delete out.$schema;
  return out;
}

export async function callStructured<T>(c: StructuredCall<T>): Promise<CallResult<T>> {
  if (!c.key) throw new LlmError("no_key", "No OpenRouter key");
  const body = {
    model: c.model,
    messages: c.messages,
    max_tokens: c.maxTokens,
    // Only where the model takes it: with require_parameters, an unsupported
    // parameter leaves no provider at all (see MODELS in config.ts).
    ...(takesTemperature(c.model) ? { temperature: 0 } : {}),
    // Hidden reasoning as low as it goes, where the model reasons by default.
    ...(reasoningFor(c.model) ? { reasoning: reasoningFor(c.model) } : {}),
    response_format: {
      type: "json_schema",
      json_schema: { name: c.schemaName, strict: true, schema: jsonSchemaFor(c.schema) },
    },
    provider: { require_parameters: true }, // only providers that honour the schema
    usage: { include: true },
  };

  const started = performance.now();
  const { res, text } = await send(c.fetch, `${OPENROUTER_BASE_URL}/chat/completions`, c.key, c.timeoutMs, {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!res.ok) throw httpError(res.status, text, c.key);

  const payload = parseJson(text);
  const apiError = errorIn(payload);
  if (apiError) throw new LlmError(apiError.kind, apiError.message, { status: res.status, secrets: [c.key] });

  const parsed = completionShape.safeParse(payload);
  if (!parsed.success) throw new LlmError("bad_output", "Response has no message", { raw: text, secrets: [c.key] });
  const choice = parsed.data.choices[0]!;
  // Redacted even on success: the raw output goes to the decision log.
  const raw = redact(choice.message.content ?? "", c.key);
  if (choice.finish_reason === "length") {
    throw new LlmError("bad_output", "Output cut off by the token cap", { raw, secrets: [c.key] });
  }

  const json = parseJson(raw);
  if (json === undefined) throw new LlmError("bad_output", "Output is not JSON", { raw, secrets: [c.key] });
  const value = c.schema.safeParse(json);
  if (!value.success) {
    throw new LlmError("bad_output", `Output doesn't match the schema: ${summariseIssues(value.error)}`, { raw, secrets: [c.key] });
  }

  const served = parsed.data.model ?? c.model;
  if (!sameModel(c.model, served)) logLlm("warn", "openrouter_served_other_model", { asked: c.model, served }, [c.key]);

  return {
    value: value.data,
    raw,
    model: served,
    latencyMs: Math.round(performance.now() - started),
    tokensIn: parsed.data.usage?.prompt_tokens ?? null,
    tokensOut: parsed.data.usage?.completion_tokens ?? null,
    cost: parsed.data.usage?.cost ?? null,
  };
}

// "Test & save" in the key popup, step 1: is the key valid? GET /key.
export async function checkKey(key: string, fetchFn?: FetchLike): Promise<{ label: string | null; limitRemaining: number | null; usage: number | null }> {
  if (!key) throw new LlmError("no_key", "No OpenRouter key");
  const { res, text } = await send(fetchFn, `${OPENROUTER_BASE_URL}/key`, key, CALLS.keyCheck.timeoutMs, { method: "GET" });
  if (!res.ok) throw httpError(res.status, text, key);
  const data = keyShape.safeParse(parseJson(text));
  if (!data.success) throw new LlmError("bad_output", "Unexpected answer from /key", { secrets: [key] });
  const d = data.data.data;
  return { label: d.label ?? null, limitRemaining: d.limit_remaining ?? null, usage: d.usage ?? null };
}

// "Test & save", step 2: one tiny structured-output call to the chosen model.
export async function testModel(key: string, model: string, fetchFn?: FetchLike): Promise<void> {
  await callStructured({
    key,
    model,
    messages: [{ role: "user", content: 'Reply with {"ok": true}.' }],
    schemaName: "ping",
    schema: z.object({ ok: z.boolean() }),
    maxTokens: CALLS.keyCheck.maxTokens,
    timeoutMs: CALLS.keyCheck.timeoutMs,
    fetch: fetchFn,
  });
}

// "anthropic/claude-haiku-5.5-20261007" is a dated name for the model asked.
// Anything else is logged: we never switch models, so it should not happen.
export function sameModel(asked: string, served: string): boolean {
  const base = asked.replace(/:free$/, "");
  if (served === asked || served === base) return true;
  return served.startsWith(`${base}-`) && /^\d{4}-?\d{2}-?\d{2}$/.test(served.slice(base.length + 1)); // a date, nothing else
}

// ─── Plumbing ─────────────────────────────────────────────────────────────────

// The time limit covers the whole answer, body included: a server can send
// its headers at once and the body much later.
async function send(fetchFn: FetchLike | undefined, url: string, key: string, timeoutMs: number, init: RequestInit): Promise<{ res: Response; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response | undefined;
  try {
    res = await (fetchFn ?? fetch)(url, {
      ...init,
      signal: controller.signal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    });
    return { res, text: await res.text() };
  } catch (err) {
    if (controller.signal.aborted) throw new LlmError("timeout", `No answer within ${timeoutMs} ms`, { secrets: [key] });
    if (res) throw new LlmError("network", "Connection dropped while reading the answer", { secrets: [key] });
    const message = err instanceof Error ? err.message : String(err);
    logLlm("warn", "openrouter_network_error", { url, message }, [key]);
    throw new LlmError("network", `Network error: ${message}`, { secrets: [key] });
  } finally {
    clearTimeout(timer);
  }
}

function httpError(status: number, text: string, key: string): LlmError {
  const message = errorIn(parseJson(text))?.message ?? `HTTP ${status}`;
  logLlm("warn", "openrouter_http_error", { status, message }, [key]);
  return new LlmError(kindForStatus(status), message, { status, secrets: [key] });
}

// OpenRouter can also return an error inside a 200 response.
function errorIn(payload: unknown): { kind: LlmErrorKind; message: string } | null {
  const e = errorShape.safeParse(payload);
  if (!e.success) return null;
  const code = typeof e.data.error.code === "number" ? e.data.error.code : 500;
  return { kind: kindForStatus(code), message: e.data.error.message ?? `Error ${code}` };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function summariseIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}

const completionShape = z.object({
  model: z.string().optional(),
  choices: z
    .array(z.object({ finish_reason: z.string().nullish(), message: z.object({ content: z.string().nullish() }) }))
    .min(1),
  usage: z
    .object({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional(), cost: z.number().optional() })
    .nullish(),
});

const errorShape = z.object({
  error: z.object({ code: z.union([z.number(), z.string()]).optional(), message: z.string().optional() }),
});

const keyShape = z.object({
  data: z.object({ label: z.string().nullish(), limit_remaining: z.number().nullish(), usage: z.number().nullish() }),
});

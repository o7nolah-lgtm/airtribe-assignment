// Shared plumbing for the API routes: JSON in, JSON out, one error shape.
//
// Every error the client sees is { error: { code, message, ... } } with a
// 4xx or 5xx status. Bad input is always a 4xx with a message that says what
// to fix, never a crash. Anything unexpected is a 500 with a generic message;
// the details go to the log, redacted (the key never reaches a log or a
// response).

import { z } from "zod";
import { userMessage, type LlmError } from "../llm/errors";
import { logLlm } from "../llm/log";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });

const errorBody = (code: string, message: string, extra: Record<string, unknown> = {}) => ({ error: { code, message, ...extra } });

// The largest request body we read. Messages are capped far below this.
export const MAX_BODY_BYTES = 16 * 1024;

// Reads and validates a JSON body. Too big, not JSON, or the wrong shape: a
// 4xx that names the problem.
export async function readJson<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) throw new ApiError(413, "body_too_large", `Request body is over ${MAX_BODY_BYTES} bytes.`);
  let text: string;
  try {
    text = await req.text();
  } catch {
    throw new ApiError(400, "bad_body", "Couldn't read the request body.");
  }
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) throw new ApiError(413, "body_too_large", `Request body is over ${MAX_BODY_BYTES} bytes.`);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ApiError(400, "bad_json", "Request body must be JSON.");
  }
  return parse(schema, data, "body");
}

// Validates path or query values the same way.
export function parse<T>(schema: z.ZodType<T>, data: unknown, where: "body" | "query" | "path"): T {
  const r = schema.safeParse(data);
  if (r.success) return r.data;
  const issues = r.error.issues.map((i) => ({ field: i.path.join(".") || where, problem: i.message }));
  const first = issues[0]!;
  throw new ApiError(400, "invalid_input", `${first.field}: ${first.problem}`, { issues });
}

export const uuidParam = (name: string) => z.string().uuid(`${name} must be a UUID`);

export const queryObject = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);

// A key error from readLlmSettings, as a response: 401 without a key, 400
// for a model that isn't in our list. Carries what the UI should say.
export function llmSettingsError(error: LlmError): ApiError {
  const status = error.kind === "no_key" ? 401 : 400;
  return new ApiError(status, error.kind, userMessage(error.kind).body, { ui: userMessage(error.kind) });
}

// Runs a handler: ApiError becomes its response; anything else is logged
// (redacted, with the request's key) and becomes a plain 500.
export async function handle(route: string, req: Request, fn: () => Promise<Response>, secrets: string[] = []): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiError) return json(errorBody(err.code, err.message, err.extra), err.status);
    const key = req.headers.get("x-openrouter-key");
    logLlm("error", "api_error", { route, error: err instanceof Error ? `${err.name}: ${err.message}\n${err.stack ?? ""}` : String(err) }, [key, ...secrets]);
    return json(errorBody("internal", "Something went wrong on our side. Try again."), 500);
  }
}

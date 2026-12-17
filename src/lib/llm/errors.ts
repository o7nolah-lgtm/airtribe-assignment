import { FREE_MODEL } from "./config";
import { redact } from "./redact";

// What can go wrong with a call, as the rest of the app needs to tell it apart.
export type LlmErrorKind =
  // The user's key or account: the message is marked failed, no bot reply,
  // and the UI says what to fix (PLAN.md §4).
  | "no_key"
  | "invalid_key" //     401
  | "no_credits" //      402
  | "no_model_access" // 403, or 404 "no endpoints" for this model and its parameters
  | "rate_limited" //    429
  | "model_not_allowed" // the request named a model that isn't in our list
  // Everything else: extraction falls back to "stay in the flow" (row 1), the
  // reply falls back to its template.
  | "timeout"
  | "network"
  | "upstream" //        5xx, or an error OpenRouter didn't classify
  | "bad_request" //     400: our request was wrong
  | "bad_output"; //     not JSON, wrong shape, or cut off by the token cap

const KEY_ERRORS: LlmErrorKind[] = ["no_key", "invalid_key", "no_credits", "no_model_access", "rate_limited", "model_not_allowed"];

// Never holds the key, and the message is always redacted. No `cause` is
// attached, because a fetch error's message can echo request headers.
export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  readonly status: number | null;
  readonly raw: string | null; // redacted model output, for the decision log

  constructor(kind: LlmErrorKind, message: string, opts: { status?: number; raw?: string; secrets?: string[] } = {}) {
    const secrets = opts.secrets ?? [];
    super(redact(message, ...secrets));
    this.name = "LlmError";
    this.kind = kind;
    this.status = opts.status ?? null;
    this.raw = opts.raw === undefined ? null : redact(opts.raw, ...secrets);
    // The stack is built from the message passed to super(), already redacted.
  }

  toJSON() {
    return { name: this.name, kind: this.kind, status: this.status, message: this.message };
  }
}

export const isKeyError = (e: unknown): boolean => e instanceof LlmError && KEY_ERRORS.includes(e.kind);

export function kindForStatus(status: number): LlmErrorKind {
  if (status === 401) return "invalid_key";
  if (status === 402) return "no_credits";
  if (status === 403 || status === 404) return "no_model_access";
  if (status === 408) return "timeout";
  if (status === 429) return "rate_limited";
  if (status === 400) return "bad_request";
  return "upstream";
}

// What the chat screen shows for a key error. `offerFreeModel`: show a
// one-click switch to the free model. Never switched without the click.
// What the UI says for an error. The free model is offered only where it
// helps, and never to someone already on it.
export function userMessage(kind: LlmErrorKind, currentModel?: string): { title: string; body: string; offerFreeModel: boolean } {
  const m = message(kind);
  return currentModel === FREE_MODEL ? { ...m, offerFreeModel: false } : m;
}

function message(kind: LlmErrorKind): { title: string; body: string; offerFreeModel: boolean } {
  switch (kind) {
    case "model_not_allowed":
      return { title: "Pick a model from the list", body: "That model isn't one we support. Choose one in settings.", offerFreeModel: false };
    case "no_key":
      return { title: "Add your OpenRouter key", body: "Chat needs your own key. Leads, tickets and past chats still open.", offerFreeModel: false };
    case "invalid_key":
      return { title: "That key didn't work", body: "OpenRouter rejected the key. Check it in settings and try again.", offerFreeModel: false };
    case "no_credits":
      return { title: "Out of credits", body: "Your OpenRouter account has no credits left for this model.", offerFreeModel: true };
    case "no_model_access":
      return { title: "Model not available", body: "Your key can't use this model right now.", offerFreeModel: true };
    case "rate_limited":
      return { title: "Too many requests", body: "OpenRouter is rate-limiting this key. Wait a moment and retry.", offerFreeModel: true };
    case "timeout":
    case "network":
    case "upstream":
      return { title: "The model didn't answer", body: "Something went wrong on the way. Try again.", offerFreeModel: false };
    case "bad_request":
    case "bad_output":
      return { title: "Something went wrong", body: "The model's answer couldn't be used. Try again.", offerFreeModel: false };
  }
}

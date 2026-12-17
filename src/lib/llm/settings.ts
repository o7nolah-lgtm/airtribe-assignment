// The user's OpenRouter key and chosen model, sent with every chat request
// (BYOK). Read here, used for that request only, never stored on the server.
// Only models in our list are accepted; an unknown one is refused, never
// swapped for another.

import { DEFAULT_MODEL, MODELS, type ModelId } from "./config";
import { LlmError } from "./errors";

export const LLM_HEADERS = { key: "x-openrouter-key", model: "x-openrouter-model" } as const;

export type LlmSettings = { key: string; model: ModelId };

export const isAllowedModel = (id: string): id is ModelId => MODELS.some((m) => m.id === id);

export function readLlmSettings(headers: Headers): { ok: true; settings: LlmSettings } | { ok: false; error: LlmError } {
  const key = headers.get(LLM_HEADERS.key)?.trim() ?? "";
  if (!key) return { ok: false, error: new LlmError("no_key", "No OpenRouter key") };
  // No header: the default, which the settings popup shows as selected.
  const model = headers.get(LLM_HEADERS.model) ?? DEFAULT_MODEL;
  if (!isAllowedModel(model)) {
    return { ok: false, error: new LlmError("model_not_allowed", `Model not in our list: ${model.slice(0, 80)}`, { secrets: [key] }) };
  }
  return { ok: true, settings: { key, model } };
}

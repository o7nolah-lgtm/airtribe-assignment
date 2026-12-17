// Everything about the LLM layer that's a setting rather than logic.

// The short model list offered in the key popup. Each one supports
// structured outputs on OpenRouter (checked per provider, December 2026).
// The user picks; the app never switches models on its own.
// `temperature`: whether the model takes it (OpenRouter's supported_parameters).
// We send require_parameters, so a parameter the model doesn't take rules
// out every provider (404 "No endpoints found that can handle the requested
// parameters"). Only send temperature where it's listed.
export const MODELS = [
  { id: "anthropic/claude-haiku-5.5", label: "Claude Haiku 5.5", tier: "default", temperature: false },
  { id: "openai/gpt-6-luna", label: "GPT-6 Luna", tier: "backup", temperature: false },
  { id: "z-ai/glm-5.3:free", label: "GLM 5.3 (free, rate-limited)", tier: "free", temperature: true },
] as const;

export const takesTemperature = (model: string): boolean => MODELS.find((m) => m.id === model)?.temperature ?? false;

export type ModelId = (typeof MODELS)[number]["id"];
export const DEFAULT_MODEL: ModelId = MODELS[0].id;
export const FREE_MODEL: ModelId = MODELS[2].id;

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

// Timeouts and output caps per call (PLAN.md §4: well under the 60 s lease).
export const CALLS = {
  extraction: { timeoutMs: 20_000, maxTokens: 1_000 },
  reply: { timeoutMs: 10_000, maxTokens: 400 },
  keyCheck: { timeoutMs: 10_000, maxTokens: 20 },
} as const;

export const PROMPT_VERSIONS = { extraction: "extract-v2", reply: "reply-v2" } as const;

// The optional verifier for unverified values (PLAN.md §3a). Off unless
// JEV_VERIFIER=on. It only ever rejects a value; it never adds or changes one.
export type VerifierConfig = {
  enabled: boolean;
  model: string;
  url: string;
  threshold: number; // below this: rejected, ask again
  timeoutMs: number;
};

export function verifierConfig(env: Record<string, string | undefined> = process.env): VerifierConfig {
  return {
    enabled: env.JEV_VERIFIER === "on",
    model: "typesafe/jev-1.14",
    url: "https://openrouter.ai/api/alpha/decisions",
    threshold: 0.1,
    timeoutMs: 2_000,
  };
}

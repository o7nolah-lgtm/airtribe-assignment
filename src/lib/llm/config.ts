// Everything about the LLM layer that's a setting rather than logic.

// The short model list offered in the key popup. Each one supports
// structured outputs on OpenRouter (checked per provider, December 2026).
// The user picks; the app never switches models on its own.
// `temperature`: whether the model takes it (OpenRouter's supported_parameters).
// We send require_parameters, so a parameter the model doesn't take rules
// out every provider (404 "No endpoints found that can handle the requested
// parameters"). Only send temperature where it's listed.
// `reasoning`: hidden reasoning set as low as it goes, where the model reasons
// by default. Luna: 64–83 hidden tokens and ~3 s per extraction, minimal ~1.6 s.
// Nemotron free: 490–1,000 hidden tokens (it hit the cap); minimal doesn't
// stop it, none does (0, ~2.8 s). Haiku doesn't reason unless asked.
// GLM 5.3 free was the free option until its shared pool kept returning 429.
// `blurb`: the few words after the name in the popup. Backed by the step 5
// eval: Haiku got 97% of turns right, Luna 91%, the free model 85% (and it
// saves some wrong values code can't catch). Haiku and Luna cost the same on
// OpenRouter (December 2026: $0.10 in, $0.50 out per million tokens), so
// Luna is the backup, not the cheaper one.
export const MODELS = [
  { id: "anthropic/claude-haiku-5.5", label: "Claude Haiku 5.5", short: "Haiku 5.5", tier: "default", temperature: false, reasoning: null, blurb: "best replies" },
  { id: "openai/gpt-6-luna", label: "GPT-6 Luna", short: "Luna", tier: "backup", temperature: false, reasoning: "minimal", blurb: "paid backup" },
  { id: "nvidia/nemotron-3.5-super-vl:free", label: "Nemotron 3.5", short: "Nemotron", tier: "free", temperature: true, reasoning: "none", blurb: "free and less accurate" },
] as const;

const entry = (model: string) => MODELS.find((m) => m.id === model);
export const takesTemperature = (model: string): boolean => entry(model)?.temperature ?? false;
export const reasoningFor = (model: string): { effort: "minimal" | "none" } | undefined => {
  const effort = entry(model)?.reasoning;
  return effort ? { effort } : undefined;
};

export type ModelId = (typeof MODELS)[number]["id"];
export const DEFAULT_MODEL: ModelId = MODELS[0].id;
export const FREE_MODEL: ModelId = MODELS[2].id;

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

// Timeouts and output caps per call (PLAN.md §4: well under the 60 s lease).
export const CALLS = {
  extraction: { timeoutMs: 20_000, maxTokens: 1_000 },
  // 2,000: room for a full 1,200-character reply in Tamil or Devanagari,
  // which take several tokens per character (400 cut a Tamil reply off).
  reply: { timeoutMs: 10_000, maxTokens: 2_000 },
  keyCheck: { timeoutMs: 10_000, maxTokens: 20 },
} as const;

export const PROMPT_VERSIONS = { extraction: "extract-v4", reply: "reply-v7" } as const;


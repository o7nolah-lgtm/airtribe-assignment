import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL, FREE_MODEL, MODELS } from "./config";
import { isKeyError, LlmError, userMessage } from "./errors";
import { LLM_HEADERS, readLlmSettings } from "./settings";
import { FAKE_KEY } from "./testing";

const headers = (h: Record<string, string>) => new Headers(h);

describe("readLlmSettings: the key and model sent with each request", () => {
  it("reads the key and a model from our list", () => {
    const r = readLlmSettings(headers({ [LLM_HEADERS.key]: FAKE_KEY, [LLM_HEADERS.model]: FREE_MODEL }));
    expect(r).toEqual({ ok: true, settings: { key: FAKE_KEY, model: FREE_MODEL } });
  });

  it.each(MODELS.map((m) => [m.id]))("accepts %s", (id) => {
    expect(readLlmSettings(headers({ [LLM_HEADERS.key]: FAKE_KEY, [LLM_HEADERS.model]: id })).ok).toBe(true);
  });

  it("no model header: the default model, which is what the user saw selected", () => {
    const r = readLlmSettings(headers({ [LLM_HEADERS.key]: FAKE_KEY }));
    expect(r).toMatchObject({ ok: true, settings: { model: DEFAULT_MODEL } });
  });

  it.each([
    ["a model not in our list", "openai/gpt-6-luna-pro"],
    ["a near miss", "z-ai/glm-5.3"],
    ["different case", "Anthropic/Claude-Haiku-5.5"],
    ["OpenRouter's auto router", "openrouter/auto"],
  ])("refuses %s, and never swaps in another model", (_what, model) => {
    const r = readLlmSettings(headers({ [LLM_HEADERS.key]: FAKE_KEY, [LLM_HEADERS.model]: model }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe("model_not_allowed");
    expect(JSON.stringify(r.error)).not.toContain(FAKE_KEY);
  });

  it("no key: no_key, whatever the model", () => {
    const r = readLlmSettings(headers({ [LLM_HEADERS.model]: DEFAULT_MODEL }));
    expect(r).toMatchObject({ ok: false, error: { kind: "no_key" } });
  });

  it("a refused model is a settings error the UI explains, with no free-model shortcut", () => {
    expect(isKeyError(new LlmError("model_not_allowed", "x"))).toBe(true); // the message is marked failed; no reply
    expect(userMessage("model_not_allowed")).toMatchObject({ title: "Pick a model from the list", offerFreeModel: false });
  });
});

describe("the free-model offer", () => {
  it.each(["no_credits", "no_model_access", "rate_limited"] as const)("%s: offered on a paid model, not when already on the free one", (kind) => {
    expect(userMessage(kind, DEFAULT_MODEL).offerFreeModel).toBe(true);
    expect(userMessage(kind, FREE_MODEL).offerFreeModel).toBe(false);
  });
});

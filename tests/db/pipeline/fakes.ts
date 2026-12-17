// A fake LLM for the pipeline tests: no network, answers chosen per test,
// optional delays and hooks to force overlaps.

import type { ExtractionOutput } from "@/lib/llm/extraction-prompt";
import { LlmError, type LlmErrorKind } from "@/lib/llm/errors";
import { toUnderstanding, type ExtractionLog, type ExtractOutcome, type Extractor, type ExtractRequest } from "@/lib/llm/extractor";
import type { writeReply } from "@/lib/llm/reply";
import { templateReply } from "@/lib/llm/templates";

export const MODEL = "anthropic/claude-haiku-5.5";

const log = (): ExtractionLog => ({
  model: MODEL, servedModel: MODEL, promptVersion: "fake", latencyMs: 1, tokensIn: 1, tokensOut: 1, cost: 0, raw: "{}", error: null,
  verifier: { enabled: false, skipped: "off", scores: [] },
});

export class FakeExtractor implements Extractor {
  readonly calls: ExtractRequest[] = [];
  constructor(private readonly answer: (req: ExtractRequest, call: number) => Promise<ExtractOutcome> | ExtractOutcome) {}
  async extract(req: ExtractRequest): Promise<ExtractOutcome> {
    this.calls.push(req);
    return this.answer(req, this.calls.length);
  }
}

// What a model would answer, run through the real validation.
export function understood(req: ExtractRequest, over: Partial<ExtractionOutput> = {}, details: Partial<ExtractionOutput["details"]> = {}): ExtractOutcome {
  const out: ExtractionOutput = {
    language: "English", intents: [], wrong_fields: [], refused_fields: [], program_change: null, issues: [],
    details: { name: null, email: null, experience: null, job_role: null, program: null, ...details },
    ...over,
  };
  return { kind: "understood", understanding: toUnderstanding(out, req), language: out.language, log: log() };
}

export const said = (value: string, quote = value) => ({ value, quote, from_confirmation: false });
export const years = (y: number, quote: string) => ({ value: { from: { years: y, months: 0 }, to: null }, quote, from_confirmation: false });

export const keyError = (kind: LlmErrorKind = "no_credits"): ExtractOutcome => ({
  kind: "key_error", error: new LlmError(kind, "fake key error"), log: { ...log(), servedModel: null, error: { kind, message: "fake key error" } },
});

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The reply writer, without a model: the template, as if the call fell back.
export const fakeWriteReply: typeof writeReply = async (req) => ({
  text: templateReply(req.input),
  log: { model: req.model, servedModel: null, promptVersion: "fake", latencyMs: 0, tokensIn: null, tokensOut: null, cost: null, raw: null, fallback: "fake reply writer" },
});

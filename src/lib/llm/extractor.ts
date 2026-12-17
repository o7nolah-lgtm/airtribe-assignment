// Turns one turn's messages into an Understanding for decide(): the LLM call,
// then Zod, then the step 2 checks, then (optionally) the verifier.
// Kept behind the Extractor interface so the classifier can be swapped.

import type { TicketRow, Understanding } from "../decide/types";
import { validateExtraction, type ExtractedDetails } from "../validation/extraction";
import { matchProgram } from "../validation/programs";
import type { DetailSource, ExperienceInput, PendingQuestion, ProgramRef } from "../validation/types";
import { CALLS, PROMPT_VERSIONS } from "./config";
import { isKeyError, LlmError } from "./errors";
import {
  buildExtractionUserMessage,
  EXTRACTION_SYSTEM_PROMPT,
  extractionSchema,
  unescapeUserText,
  type ExtractionInput,
  type ExtractionOutput,
} from "./extraction-prompt";
import { callStructured, type FetchLike } from "./openrouter";
import { applyVerifier, disabledVerifier, type ValueVerifier, type VerifierReport } from "./verifier";

// What goes into bot_decisions for the extraction call.
export type ExtractionLog = {
  model: string; //              the model from our list that was asked
  servedModel: string | null; // what OpenRouter says answered, if it did
  promptVersion: string;
  latencyMs: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  cost: number | null; // USD
  raw: string | null; // redacted
  error: { kind: string; message: string } | null;
  verifier: VerifierReport;
};

export type ExtractOutcome =
  // Understood: hand it to decide().
  | { kind: "understood"; understanding: Extract<Understanding, { ok: true }>; language: string; log: ExtractionLog }
  // Timeout, bad output, 5xx: decide() gets { ok: false } and stays in the flow (row 1).
  | { kind: "failed"; understanding: Extract<Understanding, { ok: false }>; log: ExtractionLog }
  // Key problems: no decide(), the message is marked failed and the UI explains (PLAN.md §4).
  | { kind: "key_error"; error: LlmError; log: ExtractionLog };

export type ExtractRequest = ExtractionInput & {
  key: string;
  model: string;
  // The combined text of the new messages, for the quote check.
  messageText: string;
  // All the contact's open tickets, to turn a ticket id like TKT-1001 back
  // into a row id. decide() then checks it belongs to this conversation.
  allOpenTickets: TicketRow[];
};

export interface Extractor {
  extract(req: ExtractRequest): Promise<ExtractOutcome>;
}

export class OpenRouterExtractor implements Extractor {
  constructor(
    private readonly verifier: ValueVerifier = disabledVerifier,
    private readonly fetchFn?: FetchLike,
  ) {}

  async extract(req: ExtractRequest): Promise<ExtractOutcome> {
    const log: ExtractionLog = {
      model: req.model,
      servedModel: null,
      promptVersion: PROMPT_VERSIONS.extraction,
      latencyMs: null,
      tokensIn: null,
      tokensOut: null,
      cost: null,
      raw: null,
      error: null,
      verifier: { enabled: false, skipped: "not run", scores: [] },
    };
    let output: ExtractionOutput;
    try {
      const result = await callStructured({
        key: req.key,
        model: req.model,
        messages: [
          { role: "system", content: EXTRACTION_SYSTEM_PROMPT },
          { role: "user", content: buildExtractionUserMessage(req) },
        ],
        schemaName: "extraction",
        schema: extractionSchema,
        maxTokens: CALLS.extraction.maxTokens,
        timeoutMs: CALLS.extraction.timeoutMs,
        fetch: this.fetchFn,
      });
      Object.assign(log, { servedModel: result.model, latencyMs: result.latencyMs, tokensIn: result.tokensIn, tokensOut: result.tokensOut, cost: result.cost, raw: result.raw });
      output = result.value;
    } catch (err) {
      const error = err instanceof LlmError ? err : new LlmError("upstream", "Unexpected error", { secrets: [req.key] });
      log.error = { kind: error.kind, message: error.message };
      log.raw = error.raw;
      if (isKeyError(error)) return { kind: "key_error", error, log };
      return { kind: "failed", understanding: { ok: false, error: error.kind }, log };
    }

    const understanding = toUnderstanding(output, req);
    // The verifier may only move unverified values to rejected.
    const report = await this.verifier.verify({
      key: req.key,
      message: req.messageText,
      values: understanding.details.unverified,
      programs: req.programs,
    });
    log.verifier = report;
    understanding.details = applyVerifier(understanding.details, report);
    return { kind: "understood", understanding, language: output.language || "English", log };
  }
}

// ─── From the model's JSON to decide()'s input ────────────────────────────────

export function toUnderstanding(
  out: ExtractionOutput,
  ctx: { messageText: string; pendingQuestion: PendingQuestion | null; programs: ProgramRef[]; allOpenTickets: TicketRow[] },
): Extract<Understanding, { ok: true }> {
  const d = out.details;
  const details: ExtractedDetails = {
    name: detail(d.name),
    email: detail(d.email),
    experience: d.experience
      ? { value: toExperience(d.experience.value), source: toSource(d.experience) }
      : undefined,
    jobRole: detail(d.job_role),
    program: detail(d.program),
  };

  return {
    ok: true,
    intents: [...new Set(out.intents)],
    details: validateExtraction(details, {
      messageText: ctx.messageText,
      pendingQuestion: ctx.pendingQuestion,
      programs: ctx.programs,
    }),
    wrongFields: [...new Set(out.wrong_fields)],
    refusedFields: [...new Set(out.refused_fields)],
    programChange: out.program_change,
    issues: out.issues.slice(0, 2).map((i) => ({
      category: i.category,
      summary: i.summary,
      details: i.details,
      vague: i.vague,
      claimsPaid: i.claims_paid,
      programId: programIdFor(i.program, ctx.programs),
      match: toMatch(i.match, i.ticket, ctx.allOpenTickets),
    })),
  };
}

type RawDetail = { value: string; quote: string | null; from_confirmation: boolean } | null;

const toSource = (d: { quote: string | null; from_confirmation: boolean }): DetailSource =>
  d.from_confirmation ? { kind: "confirmation" } : { kind: "quote", quote: unescapeUserText(d.quote ?? "") };

const detail = (d: RawDetail) => (d ? { value: d.value, source: toSource(d) } : undefined);

type ExperienceValue = NonNullable<ExtractionOutput["details"]["experience"]>["value"];

function toExperience(v: ExperienceValue): ExperienceInput {
  return v.to ? { min: v.from, max: v.to } : v.from;
}

function programIdFor(name: string | null, programs: ProgramRef[]): string | null {
  if (!name) return null;
  const m = matchProgram(name, programs);
  return m.kind === "matched" ? m.program.id : null;
}

// The model names tickets by public id. Unknown ids stay as given, so
// decide() treats them as "not in this conversation" (row 16).
function toMatch(match: "new" | "same_as" | "unsure", ticket: string | null, tickets: TicketRow[]) {
  if (match === "unsure") return { kind: "unsure" as const };
  if (match === "same_as" && ticket) {
    const row = tickets.find((t) => t.publicId.toLowerCase() === ticket.trim().toLowerCase());
    return { kind: "same_as" as const, ticketId: row?.id ?? `unknown:${ticket}` };
  }
  if (match === "same_as") return { kind: "unsure" as const }; // "same as" without saying which
  return { kind: "new" as const };
}

// The optional verifier for unverified values (PLAN.md §3a).
//
// One call per turn, one question per unverified value. A score below the
// threshold rejects the value (not saved, asked again). Anything else, and
// every failure, leaves values exactly as they were: it can only reject.

import { z } from "zod";
import type { UnverifiedDetail, ValidationResult } from "../validation/extraction";
import type { LeadField, ProgramRef } from "../validation/types";
import { verifierConfig, type VerifierConfig } from "./config";
import { kindForStatus } from "./errors";
import { formatValue } from "./format";
import { logLlm } from "./log";
import type { FetchLike } from "./openrouter";
import { redact } from "./redact";

// What bot_decisions.verifier stores.
export type VerifierReport = {
  enabled: boolean;
  model?: string;
  latencyMs?: number;
  skipped?: string; //   why no scores: off, nothing to check, timeout, 402...
  threshold?: number;
  scores: { field: LeadField; value: unknown; score: number; rejected: boolean }[];
};

export interface ValueVerifier {
  verify(input: { key: string; message: string; values: UnverifiedDetail[]; programs: ProgramRef[] }): Promise<VerifierReport>;
}

export const disabledVerifier: ValueVerifier = {
  verify: async () => ({ enabled: false, skipped: "off", scores: [] }),
};

const DETAIL_NAMES: Record<LeadField, string> = {
  name: "full name",
  email: "email address",
  experience: "total work experience",
  jobRole: "current job or role",
  program: "program of interest",
};

const answerShape = z.object({ answers: z.record(z.string(), z.object({ noul: z.number() })) });

export class JevVerifier implements ValueVerifier {
  constructor(
    private readonly config: VerifierConfig = verifierConfig(),
    private readonly fetchFn: FetchLike = fetch,
  ) {}

  async verify({ key, message, values, programs }: Parameters<ValueVerifier["verify"]>[0]): Promise<VerifierReport> {
    const base = { enabled: this.config.enabled, model: this.config.model, threshold: this.config.threshold, scores: [] };
    if (!this.config.enabled) return { ...base, skipped: "off" };
    if (values.length === 0) return { ...base, skipped: "nothing to check" };

    // One state with every value, one question per value.
    const state: Record<string, unknown> = { user_message: message };
    const questions: Record<string, unknown> = {};
    values.forEach((v, i) => {
      const id = `v${i}`;
      state[id] = { detail: DETAIL_NAMES[v.field], extracted_value: formatValue(v.field, v.value, programs) };
      questions[id] = {
        type: "noul",
        instructions: `The user sent user_message in a chat. Does it support ${id}.extracted_value as the user's ${DETAIL_NAMES[v.field]}?`,
        criteria: {
          true: "The message means the same thing, even in another language, script or wording.",
          false: "The message says something different, or does not say this.",
        },
      };
    });

    const started = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    const skip = (why: string): VerifierReport => {
      logLlm("warn", "verifier_skipped", { why }, [key]);
      return { ...base, latencyMs: Math.round(performance.now() - started), skipped: redact(why, key) };
    };
    try {
      const res = await this.fetchFn(this.config.url, {
        method: "POST",
        signal: controller.signal,
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: this.config.model, state, questions }),
      });
      const text = await res.text();
      if (!res.ok) return skip(`${kindForStatus(res.status)} (${res.status})`);
      const parsed = answerShape.safeParse(safeJson(text));
      if (!parsed.success) return skip("bad answer");

      const scores: VerifierReport["scores"] = [];
      for (const [i, v] of values.entries()) {
        const score = parsed.data.answers[`v${i}`]?.noul;
        if (typeof score !== "number" || !Number.isFinite(score)) return skip("bad answer");
        scores.push({ field: v.field, value: v.value, score, rejected: score < this.config.threshold });
      }
      return { ...base, latencyMs: Math.round(performance.now() - started), scores };
    } catch (err) {
      if (controller.signal.aborted) return skip("timeout");
      return skip(`network: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
    }
  }
}

// Moves values the verifier rejected from accepted to rejected. Nothing else
// changes: no value is added, altered or un-rejected.
export function applyVerifier(result: ValidationResult, report: VerifierReport): ValidationResult {
  // Only values that were unverified can be rejected, whatever the report says.
  const unverifiedFields = new Set(result.unverified.map((u) => u.field));
  const rejectedFields = new Set(report.scores.filter((s) => s.rejected && unverifiedFields.has(s.field)).map((s) => s.field));
  if (rejectedFields.size === 0) return result;

  const accepted = { ...result.accepted };
  const keyFor = { name: "name", email: "email", experience: "yearsExperience", jobRole: "jobRole", program: "programId" } as const;
  for (const field of rejectedFields) delete accepted[keyFor[field]];

  return {
    accepted,
    unverified: result.unverified.filter((u) => !rejectedFields.has(u.field)),
    flags: result.flags.filter((f) => !rejectedFields.has(f.field)),
    rejected: [
      ...result.rejected,
      ...result.unverified
        .filter((u) => rejectedFields.has(u.field))
        .map((u) => ({ field: u.field, value: u.value, reason: "verifier_rejected" as const })),
    ],
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

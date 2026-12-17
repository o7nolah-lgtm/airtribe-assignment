import { contradicts, valueMatchesQuote } from "./consistency";
import { validateEmail, validateExperience, validateJobRole, validateName } from "./fields";
import { matchProgram } from "./programs";
import { checkSource } from "./quote";
import type {
  DetailSource,
  ExperienceInput,
  FieldResult,
  Flag,
  LeadField,
  PendingQuestion,
  ProgramRef,
  RejectReason,
} from "./types";

export type Detail<T> = { value: T; source: DetailSource } | null | undefined;

export type ExtractedDetails = {
  name?: Detail<string>;
  email?: Detail<string>;
  experience?: Detail<ExperienceInput>;
  jobRole?: Detail<string>;
  program?: Detail<string>;
};

export type ValidationContext = {
  // The new message, or the combined text of a batched turn.
  messageText: string;
  pendingQuestion: PendingQuestion | null;
  programs: ProgramRef[];
};

export type AcceptedDetails = {
  name?: string;
  email?: string;
  yearsExperience?: number;
  jobRole?: string;
  programId?: string;
};

export type RejectedDetail = {
  field: LeadField;
  value: unknown;
  reason: RejectReason;
  candidates?: string[]; // program slugs, for ambiguous_program
};

// A saved value that code couldn't tie to its quote. It must be echoed back
// to the user, and is what the optional verifier checks (PLAN.md §3, §3a).
export type UnverifiedDetail = {
  field: LeadField;
  value: unknown; // the normalised value, as saved
  quote: string;
};

export type ValidationResult = {
  // Every value to save: verified and unverified alike.
  accepted: AcceptedDetails;
  // The subset of accepted that is unverified.
  unverified: UnverifiedDetail[];
  flags: { field: LeadField; flag: Flag }[];
  rejected: RejectedDetail[];
};

// Runs every check on what the LLM extracted, in this order for each detail:
//   1. the quote is in the message (or it's a valid confirmation) → else rejected
//   2. the value itself is valid                                   → else rejected
//   3. code can't prove it wrong (typed email, digits)             → else rejected
//   4. code can tie the value to its quote                         → else unverified
// Experience never passes 4 (the unit isn't read), unless it's a "yes" to the
// exact value the bot asked about.
// Verified and unverified values are both accepted (saved). Unverified ones
// are also listed so they can be echoed back and optionally verified.
// Each detail stands alone: a bad
// email doesn't stop a good name in the same message from being kept.
// Order is fixed so the decision log reads the same way every time.
export function validateExtraction(details: ExtractedDetails, ctx: ValidationContext): ValidationResult {
  const result: ValidationResult = { accepted: {}, unverified: [], flags: [], rejected: [] };

  function check<T, V>(
    field: LeadField,
    detail: Detail<T>,
    validate: (value: T) => FieldResult<V> | { ok: false; reason: RejectReason; candidates?: string[] },
    save: (value: V) => void,
  ) {
    if (!detail) return;
    const source = checkSource(field, detail.value, detail.source, ctx.messageText, ctx.pendingQuestion);
    if (!source.ok) {
      result.rejected.push({ field, value: detail.value, reason: source.reason });
      return;
    }
    const r = validate(detail.value);
    if (!r.ok) {
      result.rejected.push({ field, value: detail.value, reason: r.reason, ...("candidates" in r ? { candidates: r.candidates } : {}) });
      return;
    }
    const quote = detail.source.kind === "quote" ? detail.source.quote : null;
    if (contradicts(field, detail.value, quote, ctx.messageText)) {
      result.rejected.push({ field, value: detail.value, reason: "mismatch" });
      return;
    }
    save(r.value);
    for (const flag of r.flags) result.flags.push({ field, flag });
    // A confirmation has no quote: it confirms what the bot itself asked.
    if (
      detail.source.kind === "quote" &&
      !valueMatchesQuote(field, detail.value, detail.source.quote, ctx.programs)
    ) {
      result.unverified.push({ field, value: r.value, quote: detail.source.quote });
    }
  }

  check("name", details.name, (v) => validateName(v, ctx.programs), (v) => (result.accepted.name = v));
  check("email", details.email, validateEmail, (v) => (result.accepted.email = v));
  check("experience", details.experience, validateExperience, (v) => (result.accepted.yearsExperience = v));
  check("jobRole", details.jobRole, validateJobRole, (v) => (result.accepted.jobRole = v));
  check(
    "program",
    details.program,
    (v: string) => {
      const m = matchProgram(v, ctx.programs);
      if (m.kind === "matched") return { ok: true as const, value: m.program.id, flags: [] as Flag[] };
      if (m.kind === "ambiguous") {
        return { ok: false as const, reason: "ambiguous_program" as const, candidates: m.candidates.map((c) => c.slug) };
      }
      return { ok: false as const, reason: "unknown_program" as const };
    },
    (v) => (result.accepted.programId = v),
  );

  return result;
}

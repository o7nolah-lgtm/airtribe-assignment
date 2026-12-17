// Shared types for the step 2 validators (PLAN.md §3).
// These are pure functions: no LLM, no database, no I/O.

export type LeadField = "name" | "email" | "experience" | "jobRole" | "program";

export type RejectReason =
  | "not_in_message" // the quoted words are not in the user's message
  | "bad_confirmation" // a "yes" that doesn't confirm what the bot asked
  | "mismatch" // code can prove the value wrong: not a typed email, or digits that differ
  | "filler" // "ok", "yes", "haan" ... given as a name or role
  | "bad_format"
  | "too_short"
  | "too_long"
  | "out_of_range"
  | "is_program" // a program name given as a person's name
  | "ambiguous_program"
  | "unknown_program";

export type Flag =
  | "single_word" // name has one word: decide() may ask once for a surname
  | "range_lower_bound"; // "3-4 years" stored as 3

export type FieldResult<T> =
  | { ok: true; value: T; flags: Flag[] }
  | { ok: false; reason: RejectReason };

// Where an extracted detail came from.
export type DetailSource =
  | { kind: "quote"; quote: string } // exact words from the new message
  | { kind: "confirmation" }; // a "yes" to the bot's confirm question

export type TicketCategory = "login" | "payment" | "recording" | "other";

// A vague issue waiting for the user's answer to our one clarifying question.
export type PendingIssue = {
  category: TicketCategory;
  summary: string;
  details: string;
  claimsPaid: boolean;
  programId: string | null;
};

// What the bot last asked (conversations.pending_question).
export type PendingQuestion =
  // `skipped`: how many replies in a row didn't answer it (off-topic, or
  // on-topic without the details). Used to vary, not repeat, the question.
  | { kind: "fields"; fields: LeadField[]; skipped?: number }
  | { kind: "confirm"; field: LeadField; value: string | number; skipped?: number }
  // We asked whether they'd like the team to call them about this program.
  | { kind: "offer"; programId: string }
  | { kind: "clarify"; issue: PendingIssue }
  // A nudge we sent (step 11): its text is the "question" a reply answers.
  | { kind: "nudge"; text: string }
  | { kind: "which_ticket"; ticketIds: string[]; details: string };

// The LLM returns years and months separately; code adds them up.
// "1 year 6 months" → { years: 1, months: 6 } → 1.5. Null or missing is 0.
export type Duration = { years?: number | null; months?: number | null };
export type ExperienceInput = Duration | { min: Duration; max: Duration };

export type ProgramRef = { id: string; slug: string; name: string; active: boolean };

export type ProgramMatch =
  | { kind: "matched"; program: ProgramRef }
  | { kind: "ambiguous"; candidates: ProgramRef[] }
  | { kind: "unknown" };

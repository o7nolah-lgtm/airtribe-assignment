// Database schema. Design notes live in PLAN.md §1.
//
// Duplicate protection that lives in Postgres (not just in code):
//   contacts  UNIQUE(phone)
//   leads     UNIQUE(contact_id, program_id), withdrawn rows included
//   tickets   UNIQUE(decision_id, issue_index)
//   messages  UNIQUE(conversation_id, client_message_id)
//   nudges    one pending nudge per contact (partial unique index)
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgSequence,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// ---------- enums ----------

export const conversationOrigin = pgEnum("conversation_origin", ["inbound", "nudge"]);
export const activeFlow = pgEnum("active_flow", ["none", "lead", "ticket"]);
export const messageRole = pgEnum("message_role", ["user", "bot"]);
// user messages: pending → processed | failed
// bot messages:  template (safe fallback text) → final (LLM-worded)
export const messageStatus = pgEnum("message_status", [
  "pending",
  "processed",
  "failed",
  "template",
  "final",
]);
export const decisionOutcome = pgEnum("decision_outcome", ["applied", "no_change", "failed"]);
export const leadStatus = pgEnum("lead_status", ["active", "withdrawn"]);
export const ticketCategory = pgEnum("ticket_category", ["login", "payment", "recording", "other"]);
export const ticketStatus = pgEnum("ticket_status", ["open", "resolved"]);
export const nudgeOutcome = pgEnum("nudge_outcome", [
  "pending",
  "interested",
  "declined",
  "later",
  "other",
]);

// Human-facing ticket IDs: TKT-1001, TKT-1002, ...
export const ticketPublicSeq = pgSequence("ticket_public_seq", { startWith: 1001 });

// ---------- shared column helpers ----------

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// Years of experience with two decimals, so every month count survives:
// "1.5 years" → 1.5, "3 months" → 0.25, "4 months" → 0.33. numeric(4,2)
// rounds extra decimals; the validator rounds explicitly first.
const yearsExperience = () =>
  numeric("years_experience", { precision: 4, scale: 2, mode: "number" });

// Loose structural checks as a last line of defence. The real validation
// (libphonenumber, email rules) runs in code before anything is written.
const E164 = sql.raw(`'^\\+[1-9][0-9]{6,14}$'`);
const EMAIL = sql.raw(`'^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$'`);

// ---------- tables ----------

export const programs = pgTable("programs", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  // Short, generic text the bot may quote. No fees, dates or policies.
  description: text("description").notNull(),
  // What the bot may say about the program, from Airtribe's public site:
  // who it's for, what you learn, how it runs. Never fees, dates or job
  // promises. Null where the site has nothing for this program.
  audience: text("audience"),
  curriculum: text("curriculum"),
  format: text("format"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
});

export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    phone: text("phone").notNull().unique(), // E.164
    // Partial lead details collected so far, reused across conversations.
    name: text("name"),
    email: text("email"),
    jobRole: text("job_role"),
    yearsExperience: yearsExperience(),
    interestedProgramId: uuid("interested_program_id").references(() => programs.id),
    // Blocks nudges only. Inbound chat still works.
    notInterestedAt: timestamp("not_interested_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("contacts_phone_e164", sql`${t.phone} ~ ${E164}`),
    check("contacts_email_shape", sql`${t.email} IS NULL OR ${t.email} ~ ${EMAIL}`),
    check(
      "contacts_years_experience_range",
      sql`${t.yearsExperience} IS NULL OR ${t.yearsExperience} BETWEEN 0 AND 50`,
    ),
  ],
);

export const enrollments = pgTable(
  "enrollments",
  {
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id),
    programId: uuid("program_id")
      .notNull()
      .references(() => programs.id),
    cohort: text("cohort").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.contactId, t.programId] })],
);

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id),
    origin: conversationOrigin("origin").notNull().default("inbound"),
    activeFlow: activeFlow("active_flow").notNull().default("none"),
    // What the bot last asked for, e.g. { kind: "fields", fields: ["email"] }.
    // Used to read short answers like "3" or "yes".
    pendingQuestion: jsonb("pending_question"),
    // The lead being discussed here; corrections apply to it.
    focusLeadId: uuid("focus_lead_id").references((): AnyPgColumn => leads.id),
    // How often each lead detail was refused here, e.g. { "email": 1 }.
    // Refused twice: never asked for again in this conversation (row 2a).
    refusals: jsonb("refusals").$type<Partial<Record<string, number>>>().notNull().default({}),
    // Per-conversation processing lease (PLAN.md §4).
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    createdAt: createdAt(),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("conversations_contact_idx").on(t.contactId),
    check(
      "conversations_lease_pair",
      sql`(${t.leaseToken} IS NULL) = (${t.leaseUntil} IS NULL)`,
    ),
  ],
);

export const botDecisions = pgTable(
  "bot_decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id),
    intents: text("intents").array().notNull().default(sql`'{}'::text[]`),
    extracted: jsonb("extracted"),
    // [{ field, value, reason }]
    rejected: jsonb("rejected"),
    actions: jsonb("actions"),
    rulesFired: text("rules_fired").array().notNull().default(sql`'{}'::text[]`),
    outcome: decisionOutcome("outcome").notNull(),
    model: text("model"), //             the model from our list that was asked
    servedModel: text("served_model"), // what OpenRouter says answered
    promptVersion: text("prompt_version"),
    latencyMs: integer("latency_ms"),
    tokensIn: integer("tokens_in"),
    tokensOut: integer("tokens_out"),
    rawOutput: text("raw_output"),
    error: text("error"),
    extractionFallback: boolean("extraction_fallback").notNull().default(false),
    replyFallback: boolean("reply_fallback").notNull().default(false),
    // The reply writer: model, served model, latency, tokens, and why the
    // template was used, if it was. Null until the reply step runs.
    replyLog: jsonb("reply_log"),
    createdAt: createdAt(),
  },
  (t) => [index("bot_decisions_conversation_idx").on(t.conversationId, t.createdAt)],
);

export const messages = pgTable(
  "messages",
  {
    // Global identity: gives a safe ordering without a per-conversation
    // counter that two inserts could race on.
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id),
    role: messageRole("role").notNull(),
    body: text("body").notNull(),
    // Set by the client for user messages, so retries are idempotent.
    clientMessageId: uuid("client_message_id"),
    status: messageStatus("status").notNull(),
    // Bot replies: the decision that produced them. Null for nudges.
    decisionId: uuid("decision_id").references(() => botDecisions.id),
    createdAt: createdAt(),
  },
  (t) => [
    unique("messages_conversation_client_id_uq").on(t.conversationId, t.clientMessageId),
    index("messages_conversation_idx").on(t.conversationId, t.id),
    index("messages_pending_idx")
      .on(t.conversationId, t.id)
      .where(sql`${t.status} = 'pending'`),
    check("messages_body_not_empty", sql`char_length(${t.body}) > 0`),
    check(
      "messages_status_matches_role",
      sql`(${t.role} = 'user' AND ${t.status} IN ('pending','processed','failed'))
       OR (${t.role} = 'bot' AND ${t.status} IN ('template','final'))`,
    ),
    check(
      "messages_user_has_client_id",
      sql`${t.role} <> 'user' OR ${t.clientMessageId} IS NOT NULL`,
    ),
    check("messages_decision_only_on_bot", sql`${t.role} = 'bot' OR ${t.decisionId} IS NULL`),
  ],
);

// Every decision that tried a user message, in one place.
//   handled = false: an attempt that failed and will be retried (key error,
//                    rate limit). No state change, no reply.
//   handled = true:  the decision that handled the message, whatever it did,
//                    including a fallback reply that saved nothing. Not the
//                    same as bot_decisions.outcome = 'applied' (state changed):
//                    a fallback is handled = true with outcome = 'no_change'.
// At most one handled link per message (partial unique index, same pattern as
// the pending-nudge index), so a message can never create a lead or ticket
// twice. A batched turn links several messages to one decision.
// A failed decision never handles a message. That is the pipeline's rule,
// not a database one; tests/db/pipeline checks it.
export const decisionMessages = pgTable(
  "decision_messages",
  {
    decisionId: uuid("decision_id")
      .notNull()
      .references(() => botDecisions.id),
    messageId: bigint("message_id", { mode: "number" })
      .notNull()
      .references(() => messages.id),
    // No default: every link states whether it handled the message.
    handled: boolean("handled").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.decisionId, t.messageId] }),
    uniqueIndex("decision_messages_one_handled_per_message")
      .on(t.messageId)
      .where(sql`${t.handled}`),
    index("decision_messages_message_idx").on(t.messageId),
  ],
);

export const leads = pgTable(
  "leads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id),
    programId: uuid("program_id")
      .notNull()
      .references(() => programs.id),
    // Snapshot of the six required fields at the time of the last write.
    fullName: text("full_name").notNull(),
    email: text("email").notNull(),
    phone: text("phone").notNull(),
    yearsExperience: yearsExperience().notNull(),
    jobRole: text("job_role").notNull(),
    // Withdrawn leads are ignored by every rule; they stay only so the unique
    // key holds and the lead can be reactivated (PLAN.md §2).
    status: leadStatus("status").notNull().default("active"),
    conversationId: uuid("conversation_id").references((): AnyPgColumn => conversations.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("leads_contact_program_uq").on(t.contactId, t.programId),
    check("leads_phone_e164", sql`${t.phone} ~ ${E164}`),
    check("leads_email_shape", sql`${t.email} ~ ${EMAIL}`),
    check("leads_years_experience_range", sql`${t.yearsExperience} BETWEEN 0 AND 50`),
    check("leads_full_name_not_blank", sql`btrim(${t.fullName}) <> ''`),
    check("leads_job_role_not_blank", sql`btrim(${t.jobRole}) <> ''`),
  ],
);

export const tickets = pgTable(
  "tickets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    publicId: text("public_id")
      .notNull()
      .unique()
      .default(sql`'TKT-' || nextval('ticket_public_seq')`),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id),
    // The turn that created it, and which issue of that turn (0, 1, ...).
    decisionId: uuid("decision_id")
      .notNull()
      .references(() => botDecisions.id),
    issueIndex: smallint("issue_index").notNull(),
    category: ticketCategory("category").notNull(),
    summary: text("summary").notNull(),
    details: text("details").notNull(),
    // false when the contact is not enrolled (PLAN.md §2 row 19).
    verified: boolean("verified").notNull(),
    claimsPaid: boolean("claims_paid").notNull().default(false),
    // Copied from the enrollment when known.
    programId: uuid("program_id").references(() => programs.id),
    cohort: text("cohort"),
    status: ticketStatus("status").notNull().default("open"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("tickets_decision_issue_uq").on(t.decisionId, t.issueIndex),
    index("tickets_conversation_idx").on(t.conversationId),
    check("tickets_issue_index_nonneg", sql`${t.issueIndex} >= 0`),
    check("tickets_cohort_needs_program", sql`${t.cohort} IS NULL OR ${t.programId} IS NOT NULL`),
    check("tickets_summary_not_blank", sql`btrim(${t.summary}) <> ''`),
  ],
);

export const nudges = pgTable(
  "nudges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id),
    programId: uuid("program_id").references(() => programs.id),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id),
    messageId: bigint("message_id", { mode: "number" })
      .notNull()
      .references(() => messages.id),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    outcome: nudgeOutcome("outcome").notNull().default("pending"),
  },
  (t) => [
    // At most one unanswered nudge per contact.
    uniqueIndex("nudges_one_pending_per_contact")
      .on(t.contactId)
      .where(sql`${t.outcome} = 'pending'`),
    check(
      "nudges_answered_iff_not_pending",
      sql`(${t.outcome} = 'pending') = (${t.answeredAt} IS NULL)`,
    ),
  ],
);

CREATE TYPE "public"."active_flow" AS ENUM('none', 'lead', 'ticket');--> statement-breakpoint
CREATE TYPE "public"."conversation_origin" AS ENUM('inbound', 'nudge');--> statement-breakpoint
CREATE TYPE "public"."decision_outcome" AS ENUM('applied', 'no_change', 'failed');--> statement-breakpoint
CREATE TYPE "public"."lead_status" AS ENUM('active', 'withdrawn');--> statement-breakpoint
CREATE TYPE "public"."message_role" AS ENUM('user', 'bot');--> statement-breakpoint
CREATE TYPE "public"."message_status" AS ENUM('pending', 'processed', 'failed', 'template', 'final');--> statement-breakpoint
CREATE TYPE "public"."nudge_outcome" AS ENUM('pending', 'interested', 'declined', 'later', 'other');--> statement-breakpoint
CREATE TYPE "public"."ticket_category" AS ENUM('login', 'payment', 'recording', 'other');--> statement-breakpoint
CREATE TYPE "public"."ticket_status" AS ENUM('open', 'resolved');--> statement-breakpoint
CREATE SEQUENCE "public"."ticket_public_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1001 CACHE 1;--> statement-breakpoint
CREATE TABLE "bot_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"intents" text[] DEFAULT '{}'::text[] NOT NULL,
	"extracted" jsonb,
	"rejected" jsonb,
	"actions" jsonb,
	"rules_fired" text[] DEFAULT '{}'::text[] NOT NULL,
	"outcome" "decision_outcome" NOT NULL,
	"model" text,
	"prompt_version" text,
	"latency_ms" integer,
	"tokens_in" integer,
	"tokens_out" integer,
	"raw_output" text,
	"error" text,
	"extraction_fallback" boolean DEFAULT false NOT NULL,
	"reply_fallback" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone" text NOT NULL,
	"name" text,
	"email" text,
	"job_role" text,
	"years_experience" numeric(3, 1),
	"interested_program_id" uuid,
	"not_interested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contacts_phone_unique" UNIQUE("phone"),
	CONSTRAINT "contacts_phone_e164" CHECK ("contacts"."phone" ~ '^\+[1-9][0-9]{6,14}$'),
	CONSTRAINT "contacts_email_shape" CHECK ("contacts"."email" IS NULL OR "contacts"."email" ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
	CONSTRAINT "contacts_years_experience_range" CHECK ("contacts"."years_experience" IS NULL OR "contacts"."years_experience" BETWEEN 0 AND 50)
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"origin" "conversation_origin" DEFAULT 'inbound' NOT NULL,
	"active_flow" "active_flow" DEFAULT 'none' NOT NULL,
	"pending_question" jsonb,
	"focus_lead_id" uuid,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_message_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversations_lease_pair" CHECK (("conversations"."lease_token" IS NULL) = ("conversations"."lease_until" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "decision_messages" (
	"decision_id" uuid NOT NULL,
	"message_id" bigint NOT NULL,
	"handled" boolean NOT NULL,
	CONSTRAINT "decision_messages_decision_id_message_id_pk" PRIMARY KEY("decision_id","message_id")
);
--> statement-breakpoint
CREATE TABLE "enrollments" (
	"contact_id" uuid NOT NULL,
	"program_id" uuid NOT NULL,
	"cohort" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "enrollments_contact_id_program_id_pk" PRIMARY KEY("contact_id","program_id")
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"program_id" uuid NOT NULL,
	"full_name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text NOT NULL,
	"years_experience" numeric(3, 1) NOT NULL,
	"job_role" text NOT NULL,
	"status" "lead_status" DEFAULT 'active' NOT NULL,
	"conversation_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leads_contact_program_uq" UNIQUE("contact_id","program_id"),
	CONSTRAINT "leads_phone_e164" CHECK ("leads"."phone" ~ '^\+[1-9][0-9]{6,14}$'),
	CONSTRAINT "leads_email_shape" CHECK ("leads"."email" ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
	CONSTRAINT "leads_years_experience_range" CHECK ("leads"."years_experience" BETWEEN 0 AND 50),
	CONSTRAINT "leads_full_name_not_blank" CHECK (btrim("leads"."full_name") <> ''),
	CONSTRAINT "leads_job_role_not_blank" CHECK (btrim("leads"."job_role") <> '')
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"conversation_id" uuid NOT NULL,
	"role" "message_role" NOT NULL,
	"body" text NOT NULL,
	"client_message_id" uuid,
	"status" "message_status" NOT NULL,
	"decision_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "messages_conversation_client_id_uq" UNIQUE("conversation_id","client_message_id"),
	CONSTRAINT "messages_body_not_empty" CHECK (char_length("messages"."body") > 0),
	CONSTRAINT "messages_status_matches_role" CHECK (("messages"."role" = 'user' AND "messages"."status" IN ('pending','processed','failed'))
       OR ("messages"."role" = 'bot' AND "messages"."status" IN ('template','final'))),
	CONSTRAINT "messages_user_has_client_id" CHECK ("messages"."role" <> 'user' OR "messages"."client_message_id" IS NOT NULL),
	CONSTRAINT "messages_decision_only_on_bot" CHECK ("messages"."role" = 'bot' OR "messages"."decision_id" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "nudges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"program_id" uuid,
	"conversation_id" uuid NOT NULL,
	"message_id" bigint NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	"outcome" "nudge_outcome" DEFAULT 'pending' NOT NULL,
	CONSTRAINT "nudges_answered_iff_not_pending" CHECK (("nudges"."outcome" = 'pending') = ("nudges"."answered_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "programs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "programs_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"public_id" text DEFAULT 'TKT-' || nextval('ticket_public_seq') NOT NULL,
	"contact_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"decision_id" uuid NOT NULL,
	"issue_index" smallint NOT NULL,
	"category" "ticket_category" NOT NULL,
	"summary" text NOT NULL,
	"details" text NOT NULL,
	"verified" boolean NOT NULL,
	"claims_paid" boolean DEFAULT false NOT NULL,
	"program_id" uuid,
	"cohort" text,
	"status" "ticket_status" DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tickets_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "tickets_decision_issue_uq" UNIQUE("decision_id","issue_index"),
	CONSTRAINT "tickets_issue_index_nonneg" CHECK ("tickets"."issue_index" >= 0),
	CONSTRAINT "tickets_cohort_needs_program" CHECK ("tickets"."cohort" IS NULL OR "tickets"."program_id" IS NOT NULL),
	CONSTRAINT "tickets_summary_not_blank" CHECK (btrim("tickets"."summary") <> '')
);
--> statement-breakpoint
ALTER TABLE "bot_decisions" ADD CONSTRAINT "bot_decisions_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_interested_program_id_programs_id_fk" FOREIGN KEY ("interested_program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_focus_lead_id_leads_id_fk" FOREIGN KEY ("focus_lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_messages" ADD CONSTRAINT "decision_messages_decision_id_bot_decisions_id_fk" FOREIGN KEY ("decision_id") REFERENCES "public"."bot_decisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_messages" ADD CONSTRAINT "decision_messages_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_decision_id_bot_decisions_id_fk" FOREIGN KEY ("decision_id") REFERENCES "public"."bot_decisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nudges" ADD CONSTRAINT "nudges_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nudges" ADD CONSTRAINT "nudges_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nudges" ADD CONSTRAINT "nudges_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nudges" ADD CONSTRAINT "nudges_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_decision_id_bot_decisions_id_fk" FOREIGN KEY ("decision_id") REFERENCES "public"."bot_decisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bot_decisions_conversation_idx" ON "bot_decisions" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "conversations_contact_idx" ON "conversations" USING btree ("contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "decision_messages_one_handled_per_message" ON "decision_messages" USING btree ("message_id") WHERE "decision_messages"."handled";--> statement-breakpoint
CREATE INDEX "decision_messages_message_idx" ON "decision_messages" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "messages_conversation_idx" ON "messages" USING btree ("conversation_id","id");--> statement-breakpoint
CREATE INDEX "messages_pending_idx" ON "messages" USING btree ("conversation_id","id") WHERE "messages"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "nudges_one_pending_per_contact" ON "nudges" USING btree ("contact_id") WHERE "nudges"."outcome" = 'pending';--> statement-breakpoint
CREATE INDEX "tickets_conversation_idx" ON "tickets" USING btree ("conversation_id");
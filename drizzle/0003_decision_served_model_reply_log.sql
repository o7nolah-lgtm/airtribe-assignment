ALTER TABLE "bot_decisions" ADD COLUMN "served_model" text;--> statement-breakpoint
ALTER TABLE "bot_decisions" ADD COLUMN "reply_log" jsonb;
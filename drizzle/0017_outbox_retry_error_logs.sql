CREATE TABLE "error_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"method" text,
	"path" text NOT NULL,
	"name" text,
	"message" text NOT NULL,
	"digest" text,
	"commit" text
);
--> statement-breakpoint
ALTER TABLE "event_outbox" ADD COLUMN "delivered_to" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "event_outbox" ADD COLUMN "next_attempt_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "error_logs_at_idx" ON "error_logs" USING btree ("at");
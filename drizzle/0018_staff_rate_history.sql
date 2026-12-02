CREATE TABLE "staff_rate_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"hourly_rate" integer,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "staff_rate_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "staff_rate_history" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "staff_rate_history" ADD CONSTRAINT "staff_rate_history_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_rate_history" ADD CONSTRAINT "staff_rate_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_rate_history" ADD CONSTRAINT "staff_rate_history_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_rate_history_uq" ON "staff_rate_history" USING btree ("branch_id","user_id","effective_from");--> statement-breakpoint
CREATE POLICY "staff_rate_history_branch_rls" ON "staff_rate_history" AS PERMISSIVE FOR ALL TO public USING (current_setting('app.rls', true) is distinct from 'on' or current_setting('app.is_hq', true) = 'true' or "staff_rate_history"."branch_id" = nullif(current_setting('app.branch_id', true), '')::uuid);--> statement-breakpoint
-- 지금까지의 시급을 '처음부터 이 값이었다'로 옮긴다. 이 줄이 없으면 지난 근무의 급여가 0 으로 계산된다
INSERT INTO "staff_rate_history" ("branch_id", "user_id", "effective_from", "hourly_rate")
SELECT "branch_id", "user_id", DATE '2000-01-01', "hourly_rate" FROM "staff_profiles" WHERE "hourly_rate" IS NOT NULL
ON CONFLICT DO NOTHING;

CREATE TABLE "fee_reminder_rule" (
	"school_id" uuid PRIMARY KEY NOT NULL,
	"days_before" integer DEFAULT 3 NOT NULL,
	"on_due_date" boolean DEFAULT true NOT NULL,
	"first_days_after" integer DEFAULT 7 NOT NULL,
	"repeat_every_days" integer DEFAULT 15 NOT NULL,
	"repeat_max" integer DEFAULT 3 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "fee_reminder_rule" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "fee_reminder_rule" ADD CONSTRAINT "fee_reminder_rule_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "fee_reminder_rule" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "fee_reminder_rule" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
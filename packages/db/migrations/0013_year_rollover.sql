CREATE TYPE "public"."rollover_status" AS ENUM('draft', 'scheduled', 'started', 'undone');--> statement-breakpoint
CREATE TABLE "year_rollover" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"from_year_id" uuid NOT NULL,
	"to_year_id" uuid NOT NULL,
	"status" "rollover_status" DEFAULT 'draft' NOT NULL,
	"plan" jsonb NOT NULL,
	"result" jsonb,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"starts_on" date NOT NULL,
	"started_at" timestamp with time zone,
	"undo_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "year_rollover" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "year_rollover" ADD CONSTRAINT "year_rollover_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "year_rollover" ADD CONSTRAINT "year_rollover_confirmed_by_user_account_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "year_rollover" ADD CONSTRAINT "year_rollover_from_fk" FOREIGN KEY ("school_id","from_year_id") REFERENCES "public"."academic_year"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "year_rollover" ADD CONSTRAINT "year_rollover_to_fk" FOREIGN KEY ("school_id","to_year_id") REFERENCES "public"."academic_year"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "year_rollover_one_live" ON "year_rollover" USING btree ("school_id","from_year_id") WHERE "year_rollover"."status" <> 'undone';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "year_rollover" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "year_rollover" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
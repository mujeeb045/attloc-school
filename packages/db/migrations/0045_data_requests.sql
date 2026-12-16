CREATE TYPE "public"."data_request_kind" AS ENUM('access', 'correction', 'erasure', 'school_deletion');--> statement-breakpoint
CREATE TYPE "public"."data_request_status" AS ENUM('open', 'done', 'declined', 'cancelled');--> statement-breakpoint
CREATE TABLE "data_request" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"kind" "data_request_kind" NOT NULL,
	"requested_by" uuid NOT NULL,
	"subject_student_id" uuid,
	"guardian_id" uuid,
	"channel" text DEFAULT 'parent' NOT NULL,
	"details" text,
	"status" "data_request_status" DEFAULT 'open' NOT NULL,
	"due_on" date NOT NULL,
	"response" text,
	"completed_at" timestamp with time zone,
	"completed_by" uuid,
	"erased_counts" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "data_request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "export_job" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"scope" text DEFAULT 'all' NOT NULL,
	"include_health" boolean DEFAULT false NOT NULL,
	"include_sensitive_ids" boolean DEFAULT false NOT NULL,
	"row_counts" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "export_job" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data_request" ADD CONSTRAINT "data_request_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_request" ADD CONSTRAINT "data_request_requested_by_user_account_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "export_job" ADD CONSTRAINT "export_job_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "export_job" ADD CONSTRAINT "export_job_requested_by_user_account_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "data_request_school_idx" ON "data_request" USING btree ("school_id","status","due_on");--> statement-breakpoint
CREATE INDEX "data_request_student_idx" ON "data_request" USING btree ("school_id","subject_student_id");--> statement-breakpoint
CREATE INDEX "export_job_school_idx" ON "export_job" USING btree ("school_id","created_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "data_request" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "data_request" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "export_job" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "export_job" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
-- An export log is never changed.
REVOKE UPDATE ON export_job FROM attloc_app, attloc_platform;

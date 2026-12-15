CREATE TYPE "public"."applied_via" AS ENUM('app', 'web', 'office');--> statement-breakpoint
CREATE TYPE "public"."leave_status" AS ENUM('waiting', 'approved', 'rejected', 'cancelled', 'recorded');--> statement-breakpoint
CREATE TABLE "student_leave_request" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"day_part" "day_part" DEFAULT 'full' NOT NULL,
	"reason" text NOT NULL,
	"attachment_file_id" uuid,
	"applied_by_user_id" uuid,
	"applied_via" "applied_via" NOT NULL,
	"status" "leave_status" DEFAULT 'waiting' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "student_leave_request_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "student_leave_request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "student_leave_request" ADD CONSTRAINT "student_leave_request_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_leave_request" ADD CONSTRAINT "student_leave_request_applied_by_user_id_user_account_id_fk" FOREIGN KEY ("applied_by_user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_leave_request" ADD CONSTRAINT "student_leave_request_decided_by_user_account_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_leave_request" ADD CONSTRAINT "student_leave_request_student_fk" FOREIGN KEY ("school_id","student_id") REFERENCES "public"."student"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "student_leave_request_student_idx" ON "student_leave_request" USING btree ("student_id","from_date");--> statement-breakpoint
CREATE INDEX "student_leave_request_status_idx" ON "student_leave_request" USING btree ("school_id","status");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "student_leave_request" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "student_leave_request" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
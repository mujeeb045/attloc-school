CREATE TYPE "public"."attendance_day_status" AS ENUM('open', 'submitted');--> statement-breakpoint
CREATE TYPE "public"."attendance_marked_as" AS ENUM('class_teacher', 'cover', 'office');--> statement-breakpoint
CREATE TYPE "public"."attendance_status" AS ENUM('absent', 'late', 'leave', 'half_day_leave');--> statement-breakpoint
CREATE TYPE "public"."day_part" AS ENUM('full', 'first_half', 'second_half');--> statement-breakpoint
CREATE TABLE "attendance_change" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"kind" text DEFAULT 'student' NOT NULL,
	"attendance_day_id" uuid,
	"person_id" uuid NOT NULL,
	"old_status" text NOT NULL,
	"new_status" text NOT NULL,
	"reason" text NOT NULL,
	"changed_by" uuid,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "attendance_change" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_day" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"section_id" uuid NOT NULL,
	"on_date" date NOT NULL,
	"status" "attendance_day_status" DEFAULT 'open' NOT NULL,
	"marked_by" uuid,
	"marked_as" "attendance_marked_as",
	"submitted_at" timestamp with time zone,
	"present_count" integer DEFAULT 0 NOT NULL,
	"absent_count" integer DEFAULT 0 NOT NULL,
	"late_count" integer DEFAULT 0 NOT NULL,
	"leave_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "attendance_day_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "attendance_day" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_mark" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"attendance_day_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"status" "attendance_status" NOT NULL,
	"day_part" "day_part" DEFAULT 'full' NOT NULL,
	"leave_request_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "attendance_mark" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance_change" ADD CONSTRAINT "attendance_change_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_change" ADD CONSTRAINT "attendance_change_changed_by_user_account_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_day" ADD CONSTRAINT "attendance_day_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_day" ADD CONSTRAINT "attendance_day_marked_by_user_account_id_fk" FOREIGN KEY ("marked_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_day" ADD CONSTRAINT "attendance_day_section_fk" FOREIGN KEY ("school_id","section_id") REFERENCES "public"."section"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_mark" ADD CONSTRAINT "attendance_mark_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_mark" ADD CONSTRAINT "attendance_mark_day_fk" FOREIGN KEY ("school_id","attendance_day_id") REFERENCES "public"."attendance_day"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_mark" ADD CONSTRAINT "attendance_mark_student_fk" FOREIGN KEY ("school_id","student_id") REFERENCES "public"."student"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_change_day_idx" ON "attendance_change" USING btree ("attendance_day_id");--> statement-breakpoint
CREATE INDEX "attendance_change_person_idx" ON "attendance_change" USING btree ("person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_day_section_date_key" ON "attendance_day" USING btree ("section_id","on_date");--> statement-breakpoint
CREATE INDEX "attendance_day_date_idx" ON "attendance_day" USING btree ("school_id","on_date");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_mark_day_student_key" ON "attendance_mark" USING btree ("attendance_day_id","student_id");--> statement-breakpoint
CREATE INDEX "attendance_mark_student_idx" ON "attendance_mark" USING btree ("student_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance_change" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "attendance_change" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance_day" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "attendance_day" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance_mark" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "attendance_mark" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
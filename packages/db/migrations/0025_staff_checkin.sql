CREATE TYPE "public"."checkin_device_status" AS ENUM('pending_approval', 'approved', 'rejected', 'replaced');--> statement-breakpoint
CREATE TYPE "public"."checkin_display_status" AS ENUM('active', 'off');--> statement-breakpoint
CREATE TYPE "public"."checkin_result" AS ENUM('accepted', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."staff_attendance_source" AS ENUM('qr', 'office');--> statement-breakpoint
CREATE TYPE "public"."staff_attendance_status" AS ENUM('present', 'late', 'absent', 'leave', 'half_day_leave');--> statement-breakpoint
CREATE TABLE "checkin_device" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"staff_member_id" uuid NOT NULL,
	"public_key" text NOT NULL,
	"device_name" text,
	"status" "checkin_device_status" DEFAULT 'pending_approval' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "checkin_device_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "checkin_device" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "checkin_display" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"qr_secret" text NOT NULL,
	"last_seen_at" timestamp with time zone,
	"status" "checkin_display_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "checkin_display_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "checkin_display" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "checkin_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"staff_member_id" uuid,
	"checkin_device_id" uuid,
	"display_id" uuid,
	"qr_window" bigint,
	"scanned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"device_verified" boolean DEFAULT false NOT NULL,
	"kind" text,
	"result" "checkin_result" NOT NULL,
	"reject_reason" text
);
--> statement-breakpoint
ALTER TABLE "checkin_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "staff_attendance" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"staff_member_id" uuid NOT NULL,
	"on_date" date NOT NULL,
	"status" "staff_attendance_status" NOT NULL,
	"day_part" "day_part" DEFAULT 'full' NOT NULL,
	"in_at" timestamp with time zone,
	"out_at" timestamp with time zone,
	"late_minutes" integer DEFAULT 0 NOT NULL,
	"source" "staff_attendance_source" NOT NULL,
	"marked_by" uuid,
	"reason" text,
	"note" text,
	"staff_leave_request_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "staff_attendance_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "staff_attendance" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance_change" ADD COLUMN "staff_attendance_id" uuid;--> statement-breakpoint
ALTER TABLE "checkin_device" ADD CONSTRAINT "checkin_device_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin_device" ADD CONSTRAINT "checkin_device_decided_by_user_account_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin_device" ADD CONSTRAINT "checkin_device_staff_fk" FOREIGN KEY ("school_id","staff_member_id") REFERENCES "public"."staff_member"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin_display" ADD CONSTRAINT "checkin_display_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin_event" ADD CONSTRAINT "checkin_event_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_attendance" ADD CONSTRAINT "staff_attendance_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_attendance" ADD CONSTRAINT "staff_attendance_marked_by_user_account_id_fk" FOREIGN KEY ("marked_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_attendance" ADD CONSTRAINT "staff_attendance_staff_fk" FOREIGN KEY ("school_id","staff_member_id") REFERENCES "public"."staff_member"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_attendance" ADD CONSTRAINT "staff_attendance_leave_fk" FOREIGN KEY ("school_id","staff_leave_request_id") REFERENCES "public"."staff_leave_request"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "checkin_device_one_approved_key" ON "checkin_device" USING btree ("staff_member_id") WHERE "checkin_device"."status" = 'approved';--> statement-breakpoint
CREATE INDEX "checkin_event_staff_idx" ON "checkin_event" USING btree ("staff_member_id","scanned_at");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_attendance_day_key" ON "staff_attendance" USING btree ("staff_member_id","on_date");--> statement-breakpoint
CREATE INDEX "staff_attendance_date_idx" ON "staff_attendance" USING btree ("school_id","on_date");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "checkin_device" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "checkin_device" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "checkin_display" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "checkin_display" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "checkin_event" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "checkin_event" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "staff_attendance" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "staff_attendance" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
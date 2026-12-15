CREATE TYPE "public"."message_channel" AS ENUM('push', 'sms', 'whatsapp', 'email');--> statement-breakpoint
CREATE TYPE "public"."message_purpose" AS ENUM('notice', 'staff_notice', 'alert', 'fee_reminder', 'receipt', 'urgent', 'app_invite');--> statement-breakpoint
CREATE TYPE "public"."message_status" AS ENUM('queued', 'sent', 'delivered', 'failed', 'no_app');--> statement-breakpoint
CREATE TYPE "public"."notice_audience" AS ENUM('school', 'classes', 'sections', 'students', 'all_staff', 'teachers');--> statement-breakpoint
CREATE TYPE "public"."paid_recipients" AS ENUM('all_selected', 'main_contact_only');--> statement-breakpoint
CREATE TYPE "public"."posted_as" AS ENUM('admin', 'teacher');--> statement-breakpoint
CREATE TABLE "message" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"notice_id" uuid,
	"user_id" uuid,
	"student_id" uuid,
	"guardian_id" uuid,
	"channel" "message_channel" DEFAULT 'push' NOT NULL,
	"purpose" "message_purpose" NOT NULL,
	"paid_by" text DEFAULT 'school' NOT NULL,
	"is_urgent" boolean DEFAULT false NOT NULL,
	"student_due_id" uuid,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"link" text,
	"credits" integer DEFAULT 0 NOT NULL,
	"status" "message_status" DEFAULT 'queued' NOT NULL,
	"provider" text,
	"provider_message_id" text,
	"error" text,
	"sent_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "message" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "notice" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"audience" "notice_audience" NOT NULL,
	"audience_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"attachment_file_id" uuid,
	"posted_by" uuid,
	"posted_as" "posted_as" NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_on" date,
	"recipient_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "notice_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "notice" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "notice_read" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"notice_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notice_read" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "notification_setting" (
	"school_id" uuid PRIMARY KEY NOT NULL,
	"absence_alert_on" boolean DEFAULT true NOT NULL,
	"absence_escalate_whatsapp" boolean DEFAULT false NOT NULL,
	"fee_reminders_on" boolean DEFAULT true NOT NULL,
	"paid_recipients" "paid_recipients" DEFAULT 'all_selected' NOT NULL,
	"whatsapp_receipts_on" boolean DEFAULT false NOT NULL,
	"app_invites_on" boolean DEFAULT true NOT NULL,
	"invite_on_add_student" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "notification_setting" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_user_id_user_account_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_notice_fk" FOREIGN KEY ("school_id","notice_id") REFERENCES "public"."notice"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notice" ADD CONSTRAINT "notice_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notice" ADD CONSTRAINT "notice_posted_by_user_account_id_fk" FOREIGN KEY ("posted_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notice_read" ADD CONSTRAINT "notice_read_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notice_read" ADD CONSTRAINT "notice_read_user_id_user_account_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notice_read" ADD CONSTRAINT "notice_read_notice_fk" FOREIGN KEY ("school_id","notice_id") REFERENCES "public"."notice"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_setting" ADD CONSTRAINT "notification_setting_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_user_idx" ON "message" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "message_notice_idx" ON "message" USING btree ("notice_id");--> statement-breakpoint
CREATE INDEX "message_queue_idx" ON "message" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "notice_published_idx" ON "notice" USING btree ("school_id","published_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notice_read_key" ON "notice_read" USING btree ("notice_id","user_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "message" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "message" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "notice" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "notice" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "notice_read" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "notice_read" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "notification_setting" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "notification_setting" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
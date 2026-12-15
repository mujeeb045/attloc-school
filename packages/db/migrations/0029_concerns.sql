CREATE TYPE "public"."concern_author_role" AS ENUM('parent', 'teacher', 'admin', 'system');--> statement-breakpoint
CREATE TYPE "public"."concern_category" AS ENUM('academics', 'behaviour', 'bullying', 'health', 'transport', 'fees', 'facilities', 'other');--> statement-breakpoint
CREATE TYPE "public"."concern_status" AS ENUM('open', 'in_progress', 'resolved', 'closed');--> statement-breakpoint
CREATE TABLE "concern" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"raised_by_user_id" uuid NOT NULL,
	"category" "concern_category" NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"photo_file_id" uuid,
	"status" "concern_status" DEFAULT 'open' NOT NULL,
	"assigned_to_membership_id" uuid,
	"reply_due_at" timestamp with time zone NOT NULL,
	"first_reply_at" timestamp with time zone,
	"escalated_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"reopened_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "concern_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "concern" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "concern_message" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"concern_id" uuid NOT NULL,
	"author_user_id" uuid,
	"author_role" "concern_author_role" NOT NULL,
	"body" text NOT NULL,
	"is_internal_note" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "concern_message" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "concern_setting" (
	"school_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"escalate_after_hours" integer DEFAULT 48 NOT NULL,
	"close_after_resolved_days" integer DEFAULT 7 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "concern_setting" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "concern" ADD CONSTRAINT "concern_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "concern" ADD CONSTRAINT "concern_raised_by_user_id_user_account_id_fk" FOREIGN KEY ("raised_by_user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "concern_message" ADD CONSTRAINT "concern_message_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "concern_message" ADD CONSTRAINT "concern_message_author_user_id_user_account_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "concern_message" ADD CONSTRAINT "concern_message_concern_fk" FOREIGN KEY ("school_id","concern_id") REFERENCES "public"."concern"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "concern_setting" ADD CONSTRAINT "concern_setting_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "concern_status_idx" ON "concern" USING btree ("school_id","status");--> statement-breakpoint
CREATE INDEX "concern_student_idx" ON "concern" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "concern_message_concern_idx" ON "concern_message" USING btree ("concern_id","created_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "concern" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "concern" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "concern_message" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "concern_message" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "concern_setting" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "concern_setting" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
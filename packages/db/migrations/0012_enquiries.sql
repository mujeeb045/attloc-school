CREATE TYPE "public"."enquiry_action" AS ENUM('created', 'sent', 'approved', 'more_info', 'not_joining', 'note', 'admitted');--> statement-breakpoint
CREATE TYPE "public"."enquiry_status" AS ENUM('new', 'with_principal', 'more_info', 'approved', 'admitted', 'not_joining');--> statement-breakpoint
CREATE TYPE "public"."heard_from" AS ENUM('friend', 'sibling', 'website', 'social_media', 'banner', 'walk_in', 'phone', 'other');--> statement-breakpoint
CREATE TABLE "enquiry" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"enquiry_no" text NOT NULL,
	"academic_year_id" uuid NOT NULL,
	"parent_name" text NOT NULL,
	"relation" "guardian_relation" NOT NULL,
	"mobile" text NOT NULL,
	"alt_mobile" text,
	"email" text,
	"area" text,
	"sibling_in_school" boolean DEFAULT false NOT NULL,
	"sibling_student_id" uuid,
	"transport_needed" boolean DEFAULT false NOT NULL,
	"heard_from" "heard_from",
	"follow_up_on" date,
	"notes" text,
	"status" "enquiry_status" DEFAULT 'new' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"consent_at" timestamp with time zone NOT NULL,
	"delete_after" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "enquiry_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "enquiry" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "enquiry_child" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"enquiry_id" uuid NOT NULL,
	"name" text NOT NULL,
	"dob" date,
	"gender" "gender",
	"class_id" uuid NOT NULL,
	"current_school" text,
	"student_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "enquiry_child_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "enquiry_child" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "enquiry_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"enquiry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"action" "enquiry_action" NOT NULL,
	"note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "enquiry_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "student" ADD COLUMN "enquiry_child_id" uuid;--> statement-breakpoint
ALTER TABLE "enquiry" ADD CONSTRAINT "enquiry_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enquiry" ADD CONSTRAINT "enquiry_decided_by_user_account_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enquiry" ADD CONSTRAINT "enquiry_year_fk" FOREIGN KEY ("school_id","academic_year_id") REFERENCES "public"."academic_year"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enquiry" ADD CONSTRAINT "enquiry_sibling_fk" FOREIGN KEY ("school_id","sibling_student_id") REFERENCES "public"."student"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enquiry_child" ADD CONSTRAINT "enquiry_child_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enquiry_child" ADD CONSTRAINT "enquiry_child_enquiry_fk" FOREIGN KEY ("school_id","enquiry_id") REFERENCES "public"."enquiry"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enquiry_child" ADD CONSTRAINT "enquiry_child_class_fk" FOREIGN KEY ("school_id","class_id") REFERENCES "public"."class"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enquiry_child" ADD CONSTRAINT "enquiry_child_student_fk" FOREIGN KEY ("school_id","student_id") REFERENCES "public"."student"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enquiry_event" ADD CONSTRAINT "enquiry_event_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enquiry_event" ADD CONSTRAINT "enquiry_event_enquiry_fk" FOREIGN KEY ("school_id","enquiry_id") REFERENCES "public"."enquiry"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "enquiry_school_no_key" ON "enquiry" USING btree ("school_id","enquiry_no");--> statement-breakpoint
CREATE INDEX "enquiry_status_idx" ON "enquiry" USING btree ("school_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "enquiry_child_student_key" ON "enquiry_child" USING btree ("student_id") WHERE "enquiry_child"."student_id" is not null;--> statement-breakpoint
CREATE INDEX "enquiry_event_enquiry_idx" ON "enquiry_event" USING btree ("enquiry_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "enquiry" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "enquiry" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "enquiry_child" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "enquiry_child" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "enquiry_event" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "enquiry_event" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
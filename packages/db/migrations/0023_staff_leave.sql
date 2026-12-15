CREATE TYPE "public"."leave_type_status" AS ENUM('active', 'off');--> statement-breakpoint
CREATE TABLE "leave_balance" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"staff_member_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"leave_year_start" date NOT NULL,
	"entitled" numeric(5, 1) NOT NULL,
	"carried_forward" numeric(5, 1) DEFAULT 0 NOT NULL,
	"used" numeric(5, 1) DEFAULT 0 NOT NULL,
	"adjusted" numeric(5, 1) DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "leave_balance_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "leave_balance" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_balance_adjustment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"leave_balance_id" uuid NOT NULL,
	"days" numeric(5, 1) NOT NULL,
	"reason" text NOT NULL,
	"adjusted_by" uuid,
	"adjusted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "leave_balance_adjustment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_type" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"days_per_year" numeric(5, 1) DEFAULT 0 NOT NULL,
	"carry_forward_max" numeric(5, 1) DEFAULT 0 NOT NULL,
	"paid" boolean DEFAULT true NOT NULL,
	"half_day_allowed" boolean DEFAULT true NOT NULL,
	"status" "leave_type_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "leave_type_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "leave_type" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "section_cover" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"section_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"cover_membership_id" uuid NOT NULL,
	"staff_leave_request_id" uuid,
	"assigned_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "section_cover" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "staff_leave_request" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"staff_member_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"day_part" "day_part" DEFAULT 'full' NOT NULL,
	"days" numeric(5, 1) NOT NULL,
	"reason" text NOT NULL,
	"attachment_file_id" uuid,
	"status" "leave_status" DEFAULT 'waiting' NOT NULL,
	"applied_by_user_id" uuid,
	"approver_user_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"loss_of_pay_days" numeric(5, 1) DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "staff_leave_request_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "staff_leave_request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "school" ADD COLUMN "leave_year_start_month" smallint DEFAULT 4 NOT NULL;--> statement-breakpoint
ALTER TABLE "leave_balance" ADD CONSTRAINT "leave_balance_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_balance" ADD CONSTRAINT "leave_balance_staff_fk" FOREIGN KEY ("school_id","staff_member_id") REFERENCES "public"."staff_member"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_balance" ADD CONSTRAINT "leave_balance_type_fk" FOREIGN KEY ("school_id","leave_type_id") REFERENCES "public"."leave_type"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_balance_adjustment" ADD CONSTRAINT "leave_balance_adjustment_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_balance_adjustment" ADD CONSTRAINT "leave_balance_adjustment_adjusted_by_user_account_id_fk" FOREIGN KEY ("adjusted_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_balance_adjustment" ADD CONSTRAINT "leave_balance_adjustment_balance_fk" FOREIGN KEY ("school_id","leave_balance_id") REFERENCES "public"."leave_balance"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_type" ADD CONSTRAINT "leave_type_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "section_cover" ADD CONSTRAINT "section_cover_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "section_cover" ADD CONSTRAINT "section_cover_assigned_by_user_account_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "section_cover" ADD CONSTRAINT "section_cover_section_fk" FOREIGN KEY ("school_id","section_id") REFERENCES "public"."section"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "section_cover" ADD CONSTRAINT "section_cover_leave_fk" FOREIGN KEY ("school_id","staff_leave_request_id") REFERENCES "public"."staff_leave_request"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_leave_request" ADD CONSTRAINT "staff_leave_request_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_leave_request" ADD CONSTRAINT "staff_leave_request_applied_by_user_id_user_account_id_fk" FOREIGN KEY ("applied_by_user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_leave_request" ADD CONSTRAINT "staff_leave_request_approver_user_id_user_account_id_fk" FOREIGN KEY ("approver_user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_leave_request" ADD CONSTRAINT "staff_leave_request_staff_fk" FOREIGN KEY ("school_id","staff_member_id") REFERENCES "public"."staff_member"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_leave_request" ADD CONSTRAINT "staff_leave_request_type_fk" FOREIGN KEY ("school_id","leave_type_id") REFERENCES "public"."leave_type"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "leave_balance_key" ON "leave_balance" USING btree ("staff_member_id","leave_type_id","leave_year_start");--> statement-breakpoint
CREATE UNIQUE INDEX "leave_type_code_key" ON "leave_type" USING btree ("school_id",lower("code"));--> statement-breakpoint
CREATE INDEX "section_cover_section_idx" ON "section_cover" USING btree ("section_id","from_date");--> statement-breakpoint
CREATE INDEX "section_cover_member_idx" ON "section_cover" USING btree ("cover_membership_id","from_date");--> statement-breakpoint
CREATE INDEX "staff_leave_request_staff_idx" ON "staff_leave_request" USING btree ("staff_member_id","from_date");--> statement-breakpoint
CREATE INDEX "staff_leave_request_status_idx" ON "staff_leave_request" USING btree ("school_id","status");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "leave_balance" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "leave_balance" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "leave_balance_adjustment" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "leave_balance_adjustment" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "leave_type" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "leave_type" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "section_cover" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "section_cover" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "staff_leave_request" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "staff_leave_request" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
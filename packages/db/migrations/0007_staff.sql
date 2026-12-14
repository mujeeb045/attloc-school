CREATE TYPE "public"."staff_status" AS ENUM('active', 'deactivated');--> statement-breakpoint
CREATE TABLE "staff_member" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"user_id" uuid,
	"membership_id" uuid,
	"name" text NOT NULL,
	"mobile" text,
	"job_title" text,
	"date_of_joining" date,
	"status" "staff_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "staff_member_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "staff_member" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "staff_member" ADD CONSTRAINT "staff_member_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_member" ADD CONSTRAINT "staff_member_user_id_user_account_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_member" ADD CONSTRAINT "staff_member_membership_fk" FOREIGN KEY ("school_id","membership_id") REFERENCES "public"."school_membership"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_member_active_mobile_key" ON "staff_member" USING btree ("school_id","mobile") WHERE "staff_member"."status" = 'active' and "staff_member"."mobile" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_member_membership_key" ON "staff_member" USING btree ("membership_id") WHERE "staff_member"."membership_id" is not null;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "staff_member" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "staff_member" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
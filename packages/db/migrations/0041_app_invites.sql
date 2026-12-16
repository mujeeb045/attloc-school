CREATE TYPE "public"."invite_status" AS ENUM('held', 'inviting', 'joined', 'exhausted', 'opted_out');--> statement-breakpoint
CREATE TABLE "app_invite" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"guardian_id" uuid NOT NULL,
	"status" "invite_status" NOT NULL,
	"sent_count" integer DEFAULT 0 NOT NULL,
	"last_sent_at" timestamp with time zone,
	"next_on" date,
	"stop_token" text NOT NULL,
	"opted_out_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "app_invite" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app_invite" ADD CONSTRAINT "app_invite_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_invite" ADD CONSTRAINT "app_invite_guardian_fk" FOREIGN KEY ("school_id","guardian_id") REFERENCES "public"."guardian"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_invite_guardian_key" ON "app_invite" USING btree ("guardian_id");--> statement-breakpoint
CREATE UNIQUE INDEX "app_invite_stop_token_key" ON "app_invite" USING btree ("stop_token");--> statement-breakpoint
CREATE INDEX "app_invite_due_idx" ON "app_invite" USING btree ("status","next_on");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "app_invite" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "app_invite" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
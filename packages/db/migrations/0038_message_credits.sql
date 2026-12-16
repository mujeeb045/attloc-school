CREATE TYPE "public"."credit_kind" AS ENUM('bundle', 'topup', 'grant', 'use', 'refund');--> statement-breakpoint
ALTER TYPE "public"."message_status" ADD VALUE IF NOT EXISTS 'skipped';--> statement-breakpoint
CREATE TABLE "credit_entry" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"kind" "credit_kind" NOT NULL,
	"credits" integer NOT NULL,
	"lot_id" uuid,
	"expires_on" date,
	"month" text,
	"message_id" uuid,
	"invoice_id" uuid,
	"note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "credit_entry" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "fallback_of" uuid;--> statement-breakpoint
ALTER TABLE "credit_entry" ADD CONSTRAINT "credit_entry_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_entry" ADD CONSTRAINT "credit_entry_lot_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."credit_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_entry_school_idx" ON "credit_entry" USING btree ("school_id","kind","expires_on");--> statement-breakpoint
CREATE INDEX "credit_entry_lot_idx" ON "credit_entry" USING btree ("lot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "credit_entry_bundle_key" ON "credit_entry" USING btree ("school_id","month") WHERE "credit_entry"."kind" = 'bundle';--> statement-breakpoint
CREATE UNIQUE INDEX "message_fallback_key" ON "message" USING btree ("fallback_of") WHERE "message"."fallback_of" is not null;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "credit_entry" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "credit_entry" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
CREATE TYPE "public"."upi_claim_status" AS ENUM('waiting', 'confirmed', 'rejected');--> statement-breakpoint
CREATE TABLE "upi_payment_claim" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"allocations" jsonb NOT NULL,
	"amount_paise" bigint NOT NULL,
	"upi_ref" text,
	"screenshot_file_id" uuid,
	"status" "upi_claim_status" DEFAULT 'waiting' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"reject_reason" text,
	"payment_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "upi_payment_claim" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_setting" ADD COLUMN "upi_id" text;--> statement-breakpoint
ALTER TABLE "payment_setting" ADD COLUMN "upi_payee_name" text;--> statement-breakpoint
ALTER TABLE "upi_payment_claim" ADD CONSTRAINT "upi_payment_claim_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upi_payment_claim" ADD CONSTRAINT "upi_payment_claim_user_id_user_account_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upi_payment_claim" ADD CONSTRAINT "upi_payment_claim_decided_by_user_account_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upi_payment_claim" ADD CONSTRAINT "upi_payment_claim_student_fk" FOREIGN KEY ("school_id","student_id") REFERENCES "public"."student"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "upi_payment_claim_ref_key" ON "upi_payment_claim" USING btree ("school_id","upi_ref") WHERE "upi_payment_claim"."upi_ref" is not null and "upi_payment_claim"."status" <> 'rejected';--> statement-breakpoint
CREATE INDEX "upi_payment_claim_status_idx" ON "upi_payment_claim" USING btree ("school_id","status","created_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "upi_payment_claim" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "upi_payment_claim" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
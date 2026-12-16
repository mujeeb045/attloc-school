CREATE TYPE "public"."fee_bearer" AS ENUM('school', 'parents', 'parents_cards_only');--> statement-breakpoint
CREATE TYPE "public"."pay_method" AS ENUM('upi', 'card', 'netbanking');--> statement-breakpoint
CREATE TYPE "public"."payment_order_status" AS ENUM('created', 'paid', 'failed');--> statement-breakpoint
CREATE TABLE "payment_order" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"allocations" jsonb NOT NULL,
	"amount_paise" bigint NOT NULL,
	"convenience_fee_paise" bigint DEFAULT 0 NOT NULL,
	"total_paise" bigint NOT NULL,
	"method" "pay_method" NOT NULL,
	"gateway" text NOT NULL,
	"gateway_order_id" text NOT NULL,
	"gateway_payment_id" text,
	"status" "payment_order_status" DEFAULT 'created' NOT NULL,
	"error" text,
	"payment_id" uuid,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "payment_order" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payment_setting" (
	"school_id" uuid PRIMARY KEY NOT NULL,
	"online_on" boolean DEFAULT false NOT NULL,
	"fee_bearer" "fee_bearer" DEFAULT 'school' NOT NULL,
	"gateway_account_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "payment_setting" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_order" ADD CONSTRAINT "payment_order_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_order" ADD CONSTRAINT "payment_order_user_id_user_account_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_order" ADD CONSTRAINT "payment_order_student_fk" FOREIGN KEY ("school_id","student_id") REFERENCES "public"."student"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_setting" ADD CONSTRAINT "payment_setting_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_order_gateway_key" ON "payment_order" USING btree ("gateway","gateway_order_id");--> statement-breakpoint
CREATE INDEX "payment_order_school_idx" ON "payment_order" USING btree ("school_id","created_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payment_order" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "payment_order" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payment_setting" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "payment_setting" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
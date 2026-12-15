CREATE TYPE "public"."offer_kind" AS ENUM('percent', 'amount');--> statement-breakpoint
CREATE TYPE "public"."offer_status" AS ENUM('draft', 'active', 'ended');--> statement-breakpoint
CREATE TYPE "public"."plan_status" AS ENUM('active', 'retired');--> statement-breakpoint
CREATE TYPE "public"."subscription_source" AS ENUM('signup', 'trial', 'upgrade', 'downgrade', 'pilot', 'renewal', 'granted');--> statement-breakpoint
CREATE TYPE "public"."subscription_status" AS ENUM('trial', 'active', 'expired', 'cancelled', 'suspended');--> statement-breakpoint
CREATE TABLE "credit_pack" (
	"id" uuid PRIMARY KEY NOT NULL,
	"credits" integer NOT NULL,
	"price_paise" integer NOT NULL,
	"validity_months" integer DEFAULT 12 NOT NULL,
	"valid_from" date NOT NULL,
	"valid_to" date,
	"status" "plan_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "offer" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"kind" "offer_kind" NOT NULL,
	"value" integer NOT NULL,
	"first_year_only" boolean DEFAULT true NOT NULL,
	"applies_to_plans" text[] DEFAULT '{}'::text[] NOT NULL,
	"new_schools_only" boolean DEFAULT false NOT NULL,
	"coupon_code" text,
	"valid_from" date NOT NULL,
	"valid_to" date,
	"max_uses" integer,
	"used_count" integer DEFAULT 0 NOT NULL,
	"status" "offer_status" DEFAULT 'draft' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan" (
	"code" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"student_limit" integer NOT NULL,
	"is_pro" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" "plan_status" DEFAULT 'active' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_price" (
	"id" uuid PRIMARY KEY NOT NULL,
	"plan_code" text NOT NULL,
	"valid_from" date NOT NULL,
	"valid_to" date,
	"yearly_price_paise" integer NOT NULL,
	"monthly_credits" integer DEFAULT 0 NOT NULL,
	"reason" text,
	"created_by" uuid,
	"confirmed_by_otp_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "school_subscription" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"plan_code" text NOT NULL,
	"status" "subscription_status" NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"price_paise" integer DEFAULT 0 NOT NULL,
	"offer_id" uuid,
	"discount_paise" integer DEFAULT 0 NOT NULL,
	"invoice_id" uuid,
	"source" "subscription_source" NOT NULL,
	"pending_plan_code" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "school_subscription" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "offer" ADD CONSTRAINT "offer_created_by_user_account_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_price" ADD CONSTRAINT "plan_price_plan_code_plan_code_fk" FOREIGN KEY ("plan_code") REFERENCES "public"."plan"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_price" ADD CONSTRAINT "plan_price_created_by_user_account_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "school_subscription" ADD CONSTRAINT "school_subscription_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "school_subscription" ADD CONSTRAINT "school_subscription_plan_code_plan_code_fk" FOREIGN KEY ("plan_code") REFERENCES "public"."plan"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "offer_code_key" ON "offer" USING btree ("code");--> statement-breakpoint
CREATE INDEX "plan_price_plan_idx" ON "plan_price" USING btree ("plan_code","valid_from");--> statement-breakpoint
CREATE INDEX "school_subscription_school_idx" ON "school_subscription" USING btree ("school_id","ends_on");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "school_subscription" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "school_subscription" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);
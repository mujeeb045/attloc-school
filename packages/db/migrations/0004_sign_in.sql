CREATE TYPE "public"."app_lock" AS ENUM('off', 'biometric', 'phone_lock');--> statement-breakpoint
CREATE TYPE "public"."device_platform" AS ENUM('web', 'android');--> statement-breakpoint
CREATE TYPE "public"."otp_purpose" AS ENUM('first_sign_in', 'new_device', 'forgot_pin', 'signup');--> statement-breakpoint
CREATE TYPE "public"."session_revoke_reason" AS ENUM('signed_out', 'signed_out_elsewhere', 'credential_reset', 'expired', 'deactivated');--> statement-breakpoint
CREATE TABLE "device_session" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"platform" "device_platform" NOT NULL,
	"device_id" text NOT NULL,
	"device_name" text,
	"token_hash" text NOT NULL,
	"push_token" text,
	"app_version" text,
	"app_lock" "app_lock" DEFAULT 'off' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" "session_revoke_reason"
);
--> statement-breakpoint
CREATE TABLE "otp_challenge" (
	"id" uuid PRIMARY KEY NOT NULL,
	"mobile" text NOT NULL,
	"user_id" uuid,
	"purpose" "otp_purpose" NOT NULL,
	"device_id" text NOT NULL,
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"verified_at" timestamp with time zone,
	"credential_token_hash" text,
	"credential_token_expires_at" timestamp with time zone,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "device_session" ADD CONSTRAINT "device_session_user_id_user_account_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "otp_challenge" ADD CONSTRAINT "otp_challenge_user_id_user_account_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_account"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "device_session_token_key" ON "device_session" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "device_session_user_idx" ON "device_session" USING btree ("user_id","device_id");--> statement-breakpoint
CREATE INDEX "otp_challenge_mobile_idx" ON "otp_challenge" USING btree ("mobile","created_at");--> statement-breakpoint
CREATE INDEX "otp_challenge_ip_idx" ON "otp_challenge" USING btree ("ip","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "otp_challenge_credential_token_key" ON "otp_challenge" USING btree ("credential_token_hash") WHERE "otp_challenge"."credential_token_hash" is not null;
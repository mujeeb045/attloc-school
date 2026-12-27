CREATE TABLE "sms_backup_send" (
	"id" uuid PRIMARY KEY NOT NULL,
	"challenge_id" uuid NOT NULL,
	"mobile" text NOT NULL,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sms_backup_send" ADD CONSTRAINT "sms_backup_send_challenge_id_otp_challenge_id_fk" FOREIGN KEY ("challenge_id") REFERENCES "public"."otp_challenge"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sms_backup_send_created_idx" ON "sms_backup_send" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "sms_backup_send_mobile_idx" ON "sms_backup_send" USING btree ("mobile","created_at");--> statement-breakpoint
REVOKE ALL ON sms_backup_send FROM attloc_app;

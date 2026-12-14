-- Sign-in tables hold token and code hashes: only the platform role (sign-in service) may use them.
REVOKE ALL ON device_session FROM attloc_app;--> statement-breakpoint
REVOKE ALL ON otp_challenge FROM attloc_app;

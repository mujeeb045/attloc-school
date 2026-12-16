-- Credits are a ledger: schools can read their own, only the platform (worker, Super Admin)
-- adds entries, and nobody changes one.
REVOKE INSERT, UPDATE ON credit_entry FROM attloc_app;--> statement-breakpoint
REVOKE UPDATE ON credit_entry FROM attloc_platform;

-- Schools read their invoices and payments to us; only Attloc (platform role) writes them.
REVOKE INSERT, UPDATE ON invoice, billing_payment, invoice_counter FROM attloc_app;--> statement-breakpoint
-- An issued invoice is never edited except to mark it paid or cancelled (status, paid_on).
REVOKE UPDATE ON invoice FROM attloc_platform;--> statement-breakpoint
GRANT UPDATE (status, paid_on, updated_at, updated_by) ON invoice TO attloc_platform;

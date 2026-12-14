-- Table rights that differ from the defaults set in 0000.

-- Logins hold PIN hashes. School requests may read only the public columns of a login;
-- sign-in (WBS 1.4.2) runs as attloc_platform.
REVOKE ALL ON user_account FROM attloc_app;--> statement-breakpoint
GRANT SELECT (id, mobile, display_name, status) ON user_account TO attloc_app;--> statement-breakpoint
REVOKE ALL ON platform_admin FROM attloc_app;--> statement-breakpoint
-- Schools are created by the platform only.
REVOKE INSERT ON school FROM attloc_app;--> statement-breakpoint
-- Append-only (FR-ACC-08): nobody but the owner may change an audit row.
REVOKE UPDATE ON audit_log FROM attloc_app, attloc_platform;--> statement-breakpoint
-- Subject teacher links are plain joins and may be removed.
GRANT DELETE ON section_subject TO attloc_app, attloc_platform;

-- Runtime roles (see src/schema/common.ts). They cannot log in; deployment creates login
-- users that are members of exactly one of them. Neither owns any table.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'attloc_app') THEN
    CREATE ROLE attloc_app NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'attloc_platform') THEN
    CREATE ROLE attloc_platform NOLOGIN;
  END IF;
END
$$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO attloc_app, attloc_platform;--> statement-breakpoint
-- Records are archived, never deleted (data model §1), so neither role gets DELETE by default.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO attloc_app, attloc_platform;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO attloc_app, attloc_platform;

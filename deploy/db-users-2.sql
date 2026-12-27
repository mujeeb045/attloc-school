-- Second half of the production logins, after the first migration made the runtime roles.
--   psql "$MASTER_URL/attloc" -v api_pw=... -v platform_pw=... -v queue_pw=... \
--        -v backup_pw=... -f deploy/db-users-2.sql

-- The API's school-bound connection: row-level security applies to every query.
CREATE ROLE attloc_api LOGIN PASSWORD :'api_pw' IN ROLE attloc_app;
-- Sign-in, Super Admin and the worker's cross-school jobs.
CREATE ROLE attloc_admin LOGIN PASSWORD :'platform_pw' IN ROLE attloc_platform;

-- The job queue keeps its own tables in schema pgboss and can touch nothing else.
CREATE ROLE attloc_queue LOGIN PASSWORD :'queue_pw';
CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION attloc_queue;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- Read-only login for the nightly copy to S3.
CREATE ROLE attloc_backup LOGIN PASSWORD :'backup_pw';
GRANT pg_read_all_data TO attloc_backup;

-- Each login may open only a few connections.
ALTER ROLE attloc_api CONNECTION LIMIT 30;
ALTER ROLE attloc_admin CONNECTION LIMIT 15;
ALTER ROLE attloc_queue CONNECTION LIMIT 10;
ALTER ROLE attloc_backup CONNECTION LIMIT 2;

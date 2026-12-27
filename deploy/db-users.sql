-- Production database logins (WBS 1.5.1). Run once with psql as the Lightsail master user,
-- after creating the database "attloc":
--   psql "$MASTER_URL/attloc" -v owner_pw=... \
--        -f deploy/db-users.sql
-- Make each password with: openssl rand -base64 32 | tr -d '/+=' | cut -c1-32
-- The master user is kept for emergencies only; nothing in the app uses it.

-- Owns the schema and runs migrations. Used only by deploy.sh, never by the running app.
CREATE ROLE attloc_owner LOGIN PASSWORD :'owner_pw' CREATEROLE;
GRANT ALL ON DATABASE attloc TO attloc_owner;
ALTER SCHEMA public OWNER TO attloc_owner;

\echo 'Next: MIGRATE_ONLY=1 deploy.sh, then deploy/db-users-2.sql.'

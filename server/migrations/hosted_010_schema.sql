-- Hosted PostgreSQL only. Applied by the administrative migration function
-- before 001_notebook.sql, inside one transaction. Safe to run repeatedly.
-- Sideleaf's backend-only schema. Better Auth ownership is checked by Hono.
-- No shared credentials are stored in this migration.
CREATE SCHEMA IF NOT EXISTS sideleaf;
REVOKE ALL ON SCHEMA sideleaf FROM PUBLIC;
DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sideleaf_runtime') THEN
    -- No password: the request-serving role can only sign in with an IAM token.
    CREATE ROLE sideleaf_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  -- rds_iam exists on Amazon RDS. Membership makes IAM the role's only way in.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
    GRANT rds_iam TO sideleaf_runtime;
  END IF;
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO sideleaf_runtime', current_database());
END
$role$;
ALTER ROLE sideleaf_runtime SET search_path = sideleaf;
-- The table definitions that follow are unqualified and land in this schema.
SET LOCAL search_path = sideleaf;

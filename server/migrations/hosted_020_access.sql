-- Hosted PostgreSQL only. Applied after 001_notebook.sql in the same
-- transaction. Safe to run repeatedly.
SET LOCAL search_path = sideleaf;
DO $evidence$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'legal_acceptances_bundle_sha256') THEN
    ALTER TABLE legal_acceptances
      ADD CONSTRAINT legal_acceptances_bundle_sha256 CHECK (legal_bundle_sha256 ~ '^[0-9a-f]{64}$');
  END IF;
END
$evidence$;

GRANT USAGE ON SCHEMA sideleaf TO sideleaf_runtime;
REVOKE ALL ON ALL TABLES IN SCHEMA sideleaf FROM PUBLIC, sideleaf_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA sideleaf TO sideleaf_runtime;
-- Acceptance rows are evidence. The backend can add and read them, never rewrite them.
REVOKE UPDATE, DELETE ON sideleaf.legal_acceptances FROM sideleaf_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA sideleaf REVOKE ALL ON TABLES FROM PUBLIC;

-- Row security is on for every table, with access limited to the backend role.
-- Hono and Better Auth enforce which account owns which row.
DO $policies$
DECLARE item record;
BEGIN
  FOR item IN SELECT tablename FROM pg_tables WHERE schemaname = 'sideleaf' LOOP
    EXECUTE format('ALTER TABLE sideleaf.%I ENABLE ROW LEVEL SECURITY', item.tablename);
    EXECUTE format('DROP POLICY IF EXISTS sideleaf_backend ON sideleaf.%I', item.tablename);
    EXECUTE format('DROP POLICY IF EXISTS sideleaf_backend_select ON sideleaf.%I', item.tablename);
    EXECUTE format('DROP POLICY IF EXISTS sideleaf_backend_insert ON sideleaf.%I', item.tablename);
    IF item.tablename = 'legal_acceptances' THEN
      EXECUTE 'CREATE POLICY sideleaf_backend_select ON sideleaf.legal_acceptances FOR SELECT TO sideleaf_runtime USING (true)';
      EXECUTE 'CREATE POLICY sideleaf_backend_insert ON sideleaf.legal_acceptances FOR INSERT TO sideleaf_runtime WITH CHECK (true)';
    ELSE
      EXECUTE format('CREATE POLICY sideleaf_backend ON sideleaf.%I FOR ALL TO sideleaf_runtime USING (true) WITH CHECK (true)', item.tablename);
    END IF;
  END LOOP;
END
$policies$;

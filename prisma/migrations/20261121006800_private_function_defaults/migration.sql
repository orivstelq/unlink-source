BEGIN;

-- All supported migration paths CREATE functions as the database owner. Defaults
-- belong to that effective creator, not its login, callers or future grantees.
DO $$
DECLARE creator oid;
BEGIN
  SELECT datdba INTO creator FROM pg_catalog.pg_database WHERE datname=current_database();
  IF creator IS DISTINCT FROM (SELECT oid FROM pg_catalog.pg_roles WHERE rolname=current_user) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Function defaults require the database owner';
  END IF;
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname IN('community','identity','verification','insider') AND p.proowner<>creator) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Unexpected application function creator; review ownership before migration';
  END IF;
END;
$$;

-- A per-schema REVOKE cannot remove PostgreSQL's global PUBLIC EXECUTE default.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
-- Per-schema GRANTs are additive and must not reintroduce the privilege.
ALTER DEFAULT PRIVILEGES IN SCHEMA public, community, identity, verification, insider
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Existing functions and explicit runtime EXECUTE grants are unchanged.
COMMIT;

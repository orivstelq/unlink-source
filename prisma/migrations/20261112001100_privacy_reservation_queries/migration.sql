BEGIN;
CREATE OR REPLACE FUNCTION identity.guard_account_identity() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_digest text;
BEGIN
  v_digest:=identity.lifecycle_digest('email',NEW.email);
  PERFORM pg_advisory_xact_lock(hashtextextended(v_digest,0));
  IF EXISTS(SELECT 1 FROM identity.retired_emails r WHERE r.digest=v_digest AND r.expires_at>clock_timestamp()) OR
    EXISTS(SELECT 1 FROM identity.deletion_ledger d WHERE d.account_digest=identity.lifecycle_digest('account',NEW.id::text)) THEN
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Account identity unavailable'; END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION identity.guard_retired_username() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_digest text;
BEGIN
  v_digest:=identity.lifecycle_digest('username',NEW.username_normalized);
  PERFORM pg_advisory_xact_lock(hashtextextended(v_digest,0));
  IF EXISTS(SELECT 1 FROM identity.retired_usernames r WHERE r.digest=v_digest AND r.expires_at>clock_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Public username unavailable'; END IF;
  RETURN NEW;
END;
$$;
COMMIT;

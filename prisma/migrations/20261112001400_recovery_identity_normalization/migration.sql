BEGIN;
CREATE OR REPLACE FUNCTION identity.guard_recovery_owner() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.value !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Recovery owner required'; END IF;
  NEW.value:=NEW.value::uuid::text;
  PERFORM 1 FROM identity.accounts a WHERE a.id=NEW.value::uuid FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='Recovery owner unavailable'; END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION identity.purge_account(p_account_id uuid,p_now timestamptz) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE target identity.accounts%ROWTYPE; profile uuid; username text; digest text;
BEGIN
  SELECT a.* INTO target FROM identity.accounts a WHERE a.id=p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  digest:=identity.lifecycle_digest('email',target.email);
  PERFORM pg_advisory_xact_lock(hashtextextended(digest,0));
  IF digest IS NOT NULL THEN INSERT INTO identity.retired_emails VALUES(digest,p_now+interval '2 hours') ON CONFLICT ON CONSTRAINT retired_emails_pkey DO UPDATE SET expires_at=GREATEST(identity.retired_emails.expires_at,EXCLUDED.expires_at); END IF;
  SELECT p.id,p.username_normalized INTO profile,username FROM identity.account_profiles ap JOIN community.profiles p ON p.id=ap.profile_id WHERE ap.account_id=p_account_id FOR UPDATE OF ap,p;
  IF profile IS NOT NULL THEN
    digest:=identity.lifecycle_digest('username',username);PERFORM pg_advisory_xact_lock(hashtextextended(digest,0));
    INSERT INTO identity.retired_usernames VALUES(digest,p_now+interval '365 days') ON CONFLICT ON CONSTRAINT retired_usernames_pkey DO UPDATE SET expires_at=GREATEST(identity.retired_usernames.expires_at,EXCLUDED.expires_at);
    UPDATE identity.post_reports SET explanation=NULL,status=CASE WHEN status='pending' THEN 'deleted' ELSE status END,closed_at=COALESCE(closed_at,p_now) WHERE post_id IN(SELECT p.id FROM community.posts p WHERE p.profile_id=profile);
    UPDATE identity.moderation_events SET actor_profile_id=NULL WHERE actor_profile_id=profile;
    UPDATE identity.moderation_events SET report_id=NULL WHERE report_id IN(SELECT r.id FROM identity.post_reports r WHERE r.post_id IN(SELECT p.id FROM community.posts p WHERE p.profile_id=profile));
    UPDATE identity.moderator_access_events SET profile_id=NULL,reference='PRIVACY-REDACTED' WHERE profile_id=profile;
    DELETE FROM community.posts WHERE profile_id=profile;
    DELETE FROM identity.account_profiles WHERE account_id=p_account_id;
    DELETE FROM community.profiles WHERE id=profile;
  END IF;
  UPDATE identity.post_reports SET account_id=NULL,explanation=NULL WHERE account_id=p_account_id;
  DELETE FROM identity.moderator_memberships WHERE account_id=p_account_id;
  DELETE FROM verification.metadata WHERE account_id=p_account_id;
  DELETE FROM identity.auth_verification_tokens WHERE lower(value)=p_account_id::text;
  -- Credentials, sessions, retry receipts and counters cascade with the canonical account.
  DELETE FROM identity.accounts WHERE id=p_account_id;
END;
$$;
COMMIT;

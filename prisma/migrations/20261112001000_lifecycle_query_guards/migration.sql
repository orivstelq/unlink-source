BEGIN;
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
  DELETE FROM identity.auth_verification_tokens WHERE value=p_account_id::text;
  -- Credentials, sessions, retry receipts and counters cascade with the canonical account.
  DELETE FROM identity.accounts WHERE id=p_account_id;
END;
$$;
CREATE OR REPLACE FUNCTION identity.reconcile_deletions(p_digests text[],p_dry_run boolean) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE actor uuid; matched integer:=0;
BEGIN
 IF session_user<>(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owner login required'; END IF;
 IF p_digests IS NULL OR cardinality(p_digests)>1000 OR p_dry_run IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid reconciliation batch'; END IF;
 IF p_dry_run THEN
   RETURN (SELECT count(*)::integer FROM identity.accounts a WHERE identity.lifecycle_digest('account',a.id::text)=ANY(p_digests));
 END IF;
 FOR actor IN SELECT a.id FROM identity.accounts a WHERE identity.lifecycle_digest('account',a.id::text)=ANY(p_digests) ORDER BY a.id FOR UPDATE LOOP
   matched:=matched+1;IF NOT p_dry_run THEN PERFORM identity.purge_account(actor,clock_timestamp()); END IF;
 END LOOP;
 RETURN matched;
END;
$$;
COMMIT;

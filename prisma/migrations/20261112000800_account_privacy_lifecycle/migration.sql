BEGIN;
-- PostgreSQL's supported cryptographic extension, only in the dedicated databases.
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;
CREATE TABLE identity.lifecycle_keys (name varchar(32) PRIMARY KEY, secret bytea NOT NULL CHECK(octet_length(secret)=32));
CREATE TABLE identity.deletion_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_digest char(64) NOT NULL UNIQUE,
  request_digest char(64) UNIQUE, completed_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  retry_until timestamptz(3) NOT NULL, expires_at timestamptz(3) NOT NULL,
  CHECK(account_digest ~ '^[a-f0-9]{64}$'), CHECK(request_digest IS NULL OR request_digest ~ '^[a-f0-9]{64}$'),
  CHECK(retry_until>completed_at AND expires_at>retry_until)
);
CREATE INDEX deletion_ledger_expires_at_idx ON identity.deletion_ledger(expires_at);
CREATE INDEX deletion_ledger_retry_until_idx ON identity.deletion_ledger(retry_until);
CREATE TABLE identity.retired_usernames (digest char(64) PRIMARY KEY, expires_at timestamptz(3) NOT NULL);
CREATE INDEX retired_usernames_expires_at_idx ON identity.retired_usernames(expires_at);
CREATE TABLE identity.retired_emails (digest char(64) PRIMARY KEY, expires_at timestamptz(3) NOT NULL);
CREATE INDEX retired_emails_expires_at_idx ON identity.retired_emails(expires_at);
CREATE TABLE identity.deletion_attempts (
  account_id uuid PRIMARY KEY REFERENCES identity.accounts(id) ON DELETE CASCADE ON UPDATE CASCADE,
  window_started_at timestamptz(3) NOT NULL,count integer NOT NULL CHECK(count BETWEEN 1 AND 5)
);
ALTER TABLE identity.auth_credentials ADD COLUMN credential_version integer NOT NULL DEFAULT 0 CHECK(credential_version>=0);
CREATE FUNCTION identity.version_credential() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN NEW.credential_version:=OLD.credential_version+CASE WHEN NEW.password IS DISTINCT FROM OLD.password THEN 1 ELSE 0 END; RETURN NEW; END;
$$;
CREATE TRIGGER credential_version BEFORE UPDATE ON identity.auth_credentials FOR EACH ROW EXECUTE FUNCTION identity.version_credential();

CREATE FUNCTION identity.lifecycle_digest(p_domain text,p_value text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE key bytea;
BEGIN
  SELECT secret INTO key FROM identity.lifecycle_keys WHERE name='deletion-v1';
  IF key IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL503',MESSAGE='Privacy key not provisioned'; END IF;
  RETURN encode(public.hmac(convert_to(p_domain||':'||p_value,'UTF8'),key,'sha256'),'hex');
END;
$$;
CREATE FUNCTION identity.guard_account_identity() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE digest text;
BEGIN
  digest:=identity.lifecycle_digest('email',NEW.email);
  PERFORM pg_advisory_xact_lock(hashtextextended(digest,0));
  IF EXISTS(SELECT 1 FROM identity.retired_emails r WHERE r.digest=digest AND r.expires_at>clock_timestamp()) OR
    EXISTS(SELECT 1 FROM identity.deletion_ledger d WHERE d.account_digest=identity.lifecycle_digest('account',NEW.id::text)) THEN
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Account identity unavailable'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER account_identity_reservation BEFORE INSERT OR UPDATE OF email ON identity.accounts FOR EACH ROW EXECUTE FUNCTION identity.guard_account_identity();
CREATE FUNCTION identity.guard_retired_username() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE digest text;
BEGIN
  digest:=identity.lifecycle_digest('username',NEW.username_normalized);
  PERFORM pg_advisory_xact_lock(hashtextextended(digest,0));
  IF EXISTS(SELECT 1 FROM identity.retired_usernames r WHERE r.digest=digest AND r.expires_at>clock_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Public username unavailable'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER retired_username_reservation BEFORE INSERT OR UPDATE OF username_normalized ON community.profiles FOR EACH ROW EXECUTE FUNCTION identity.guard_retired_username();
-- Only the enabled password-recovery flow writes this table. Lock its owner so a
-- reset issued concurrently with deletion cannot leave a usable orphan token.
CREATE FUNCTION identity.guard_recovery_owner() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.value !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Recovery owner required'; END IF;
  PERFORM 1 FROM identity.accounts a WHERE a.id=NEW.value::uuid FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='Recovery owner unavailable'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER recovery_owner BEFORE INSERT OR UPDATE OF value ON identity.auth_verification_tokens FOR EACH ROW EXECUTE FUNCTION identity.guard_recovery_owner();

ALTER TABLE identity.post_reports DROP CONSTRAINT post_reports_post_id_fkey;
ALTER TABLE identity.post_reports ALTER COLUMN post_id DROP NOT NULL;
ALTER TABLE identity.post_reports ADD CONSTRAINT post_reports_post_id_fkey FOREIGN KEY(post_id) REFERENCES community.posts(id) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE identity.moderation_events DROP CONSTRAINT moderation_events_post_id_fkey;
ALTER TABLE identity.moderation_events ALTER COLUMN post_id DROP NOT NULL;
ALTER TABLE identity.moderation_events ADD CONSTRAINT moderation_events_post_id_fkey FOREIGN KEY(post_id) REFERENCES community.posts(id) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE identity.moderator_access_events ALTER COLUMN profile_id DROP NOT NULL;
-- Preserve action/time/version immutability. Privacy can only remove references.
CREATE OR REPLACE FUNCTION identity.protect_audit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE owner text:=(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database());
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.created_at<=clock_timestamp()-interval '365 days' AND current_user=owner AND session_user IN (owner,current_database()||'_retention') THEN RETURN OLD; END IF;
  ELSIF TG_OP='UPDATE' AND current_user=owner AND session_user IN(owner,current_database()||'_lifecycle') THEN
    IF TG_TABLE_NAME='moderation_events' AND
      (to_jsonb(NEW)-ARRAY['actor_profile_id','post_id','report_id'])=(to_jsonb(OLD)-ARRAY['actor_profile_id','post_id','report_id']) AND
      (NEW.actor_profile_id IS NULL OR NEW.actor_profile_id IS NOT DISTINCT FROM OLD.actor_profile_id) AND
      (NEW.post_id IS NULL OR NEW.post_id IS NOT DISTINCT FROM OLD.post_id) AND
      (NEW.report_id IS NULL OR NEW.report_id IS NOT DISTINCT FROM OLD.report_id) THEN RETURN NEW;
    ELSIF TG_TABLE_NAME='moderator_access_events' AND NEW.profile_id IS NULL AND NEW.reference='PRIVACY-REDACTED' AND
      (to_jsonb(NEW)-ARRAY['profile_id','reference'])=(to_jsonb(OLD)-ARRAY['profile_id','reference']) THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Audit records are immutable except restricted privacy unlinking and expiry';
END;
$$;

CREATE FUNCTION identity.deletion_attempt(p_session_id uuid)
RETURNS TABLE(credential_id uuid,credential_version integer) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; expiry timestamptz; created timestamptz; quota identity.deletion_attempts%ROWTYPE; instant timestamptz;
BEGIN
  SELECT a.id,s.expires_at,s.created_at INTO actor,expiry,created FROM identity.accounts a JOIN identity.auth_sessions s ON s.user_id=a.id
    WHERE s.id=p_session_id AND a.email_verified FOR UPDATE OF a FOR SHARE OF s;
  instant:=clock_timestamp();
  IF actor IS NULL OR expiry<=instant THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Active confirmed session required'; END IF;
  IF created<instant-interval '15 minutes' THEN RAISE EXCEPTION USING ERRCODE='UL412',MESSAGE='Sign in again before deleting'; END IF;
  SELECT q.* INTO quota FROM identity.deletion_attempts q WHERE q.account_id=actor;
  IF FOUND AND quota.window_started_at>instant-interval '1 minute' THEN
    IF quota.count>=5 THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Deletion attempt limit'; END IF;
    UPDATE identity.deletion_attempts SET count=count+1 WHERE account_id=actor;
  ELSE
    INSERT INTO identity.deletion_attempts(account_id,window_started_at,count) VALUES(actor,instant,1)
      ON CONFLICT(account_id) DO UPDATE SET window_started_at=EXCLUDED.window_started_at,count=1;
  END IF;
  RETURN QUERY SELECT c.id,c.credential_version FROM identity.auth_credentials c WHERE c.user_id=actor AND c.provider_id='credential' FOR SHARE;
END;
$$;
-- Internal purge is also used only by explicitly authorized offline restore reconciliation.
CREATE FUNCTION identity.purge_account(p_account_id uuid,p_now timestamptz) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE target identity.accounts%ROWTYPE; profile uuid; username text; digest text;
BEGIN
  SELECT a.* INTO target FROM identity.accounts a WHERE a.id=p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  digest:=identity.lifecycle_digest('email',target.email);
  PERFORM pg_advisory_xact_lock(hashtextextended(digest,0));
  IF digest IS NOT NULL THEN INSERT INTO identity.retired_emails VALUES(digest,p_now+interval '2 hours') ON CONFLICT(digest) DO UPDATE SET expires_at=GREATEST(identity.retired_emails.expires_at,EXCLUDED.expires_at); END IF;
  SELECT p.id,p.username_normalized INTO profile,username FROM identity.account_profiles ap JOIN community.profiles p ON p.id=ap.profile_id WHERE ap.account_id=p_account_id FOR UPDATE OF ap,p;
  IF profile IS NOT NULL THEN
    digest:=identity.lifecycle_digest('username',username);PERFORM pg_advisory_xact_lock(hashtextextended(digest,0));
    INSERT INTO identity.retired_usernames VALUES(digest,p_now+interval '365 days') ON CONFLICT(digest) DO UPDATE SET expires_at=GREATEST(identity.retired_usernames.expires_at,EXCLUDED.expires_at);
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
CREATE FUNCTION identity.complete_account_deletion(p_session_id uuid,p_credential_id uuid,p_version integer,p_request uuid,p_cookie text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; expiry timestamptz; created timestamptz; instant timestamptz;
BEGIN
  IF p_request IS NULL OR p_cookie IS NULL OR length(p_cookie) NOT BETWEEN 1 AND 1024 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Deletion retry proof required'; END IF;
  SELECT a.id,s.expires_at,s.created_at INTO actor,expiry,created FROM identity.accounts a JOIN identity.auth_sessions s ON s.user_id=a.id
    WHERE s.id=p_session_id AND a.email_verified FOR UPDATE OF a FOR UPDATE OF s;
  instant:=clock_timestamp();
  IF actor IS NULL OR expiry<=instant THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Active confirmed session required'; END IF;
  IF created<instant-interval '15 minutes' THEN RAISE EXCEPTION USING ERRCODE='UL412',MESSAGE='Fresh session required'; END IF;
  PERFORM 1 FROM identity.auth_credentials c WHERE c.id=p_credential_id AND c.user_id=actor AND c.provider_id='credential' AND c.credential_version=p_version FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Credentials changed; reauthenticate'; END IF;
  PERFORM identity.purge_account(actor,instant);
  INSERT INTO identity.deletion_ledger(account_digest,request_digest,completed_at,retry_until,expires_at)
    VALUES(identity.lifecycle_digest('account',actor::text),identity.lifecycle_digest('receipt',p_request::text||':'||p_cookie),instant,instant+interval '24 hours',instant+interval '400 days');
END;
$$;
CREATE FUNCTION identity.deletion_completed(p_request uuid,p_cookie text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF p_request IS NULL OR p_cookie IS NULL OR length(p_cookie) NOT BETWEEN 1 AND 1024 THEN RETURN false; END IF;
  RETURN EXISTS(SELECT 1 FROM identity.deletion_ledger d WHERE d.request_digest=identity.lifecycle_digest('receipt',p_request::text||':'||p_cookie) AND d.retry_until>clock_timestamp());
END;
$$;
REVOKE ALL ON ALL TABLES IN SCHEMA identity FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.version_credential(),identity.lifecycle_digest(text,text),identity.guard_account_identity(),identity.guard_retired_username(),identity.guard_recovery_owner(),identity.deletion_attempt(uuid),identity.purge_account(uuid,timestamptz),identity.complete_account_deletion(uuid,uuid,integer,uuid,text),identity.deletion_completed(uuid,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION community.moderation_page(p_session_id uuid,p_view text,p_before timestamptz,p_before_id uuid,p_limit integer)
RETURNS TABLE(id uuid,created_at timestamptz,post_id uuid,title text,body text,username text,room_name text,reason text,explanation text,action text,actor_username text,version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM 1 FROM identity.community_actor(p_session_id,true);
  IF p_view IS NULL OR p_view NOT IN ('pending','hidden','history') OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 51 OR
    ((p_before IS NULL)<>(p_before_id IS NULL)) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid queue query'; END IF;
  IF p_view='pending' THEN
    RETURN QUERY SELECT r.id,r.created_at,p.id,p.title::text,p.body::text,pr.username::text,rm.name::text,r.reason::text,r.explanation::text,NULL::text,NULL::text,p.moderation_version
      FROM identity.post_reports r JOIN community.posts p ON p.id=r.post_id JOIN community.profiles pr ON pr.id=p.profile_id JOIN community.rooms rm ON rm.id=p.room_id
      WHERE r.status='pending' AND (p_before IS NULL OR (r.created_at,r.id)<(p_before,p_before_id)) ORDER BY r.created_at DESC,r.id DESC LIMIT p_limit;
  ELSIF p_view='hidden' THEN
    RETURN QUERY SELECT p.id,p.hidden_at,p.id,p.title::text,p.body::text,pr.username::text,rm.name::text,NULL::text,NULL::text,NULL::text,NULL::text,p.moderation_version
      FROM community.posts p JOIN community.profiles pr ON pr.id=p.profile_id JOIN community.rooms rm ON rm.id=p.room_id
      WHERE p.hidden_at IS NOT NULL AND p.deleted_at IS NULL AND (p_before IS NULL OR (p.hidden_at,p.id)<(p_before,p_before_id)) ORDER BY p.hidden_at DESC,p.id DESC LIMIT p_limit;
  ELSE
    RETURN QUERY SELECT e.id,e.created_at,p.id,COALESCE(p.title,'[removed content]')::text,''::text,COALESCE(pr.username,'Removed member')::text,COALESCE(rm.name,'Unavailable Room')::text,NULL::text,NULL::text,e.action::text,actor.username::text,e.version
      FROM identity.moderation_events e LEFT JOIN community.posts p ON p.id=e.post_id LEFT JOIN community.profiles pr ON pr.id=p.profile_id LEFT JOIN community.rooms rm ON rm.id=p.room_id LEFT JOIN community.profiles actor ON actor.id=e.actor_profile_id
      WHERE p_before IS NULL OR (e.created_at,e.id)<(p_before,p_before_id) ORDER BY e.created_at DESC,e.id DESC LIMIT p_limit;
  END IF;
END;
$$;
CREATE OR REPLACE FUNCTION community.moderation_review(p_session_id uuid,p_post_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  PERFORM 1 FROM identity.community_actor(p_session_id,true);
  SELECT jsonb_build_object('post',jsonb_build_object('id',p.id,'title',p.title,'body',p.body,'username',pr.username,'roomName',r.name,
    'hiddenAt',p.hidden_at,'deletedAt',p.deleted_at,'purgedAt',p.purged_at,'version',p.moderation_version),
    'reports',COALESCE((SELECT jsonb_agg(x.item ORDER BY x.created_at DESC,x.id DESC) FROM (SELECT q.id,q.created_at,jsonb_build_object('id',q.id,'reason',q.reason,'explanation',q.explanation,'status',q.status,'createdAt',q.created_at) item FROM identity.post_reports q WHERE q.post_id=p.id ORDER BY q.created_at DESC,q.id DESC LIMIT 50) x),'[]'::jsonb),
    'history',COALESCE((SELECT jsonb_agg(x.item ORDER BY x.created_at DESC,x.id DESC) FROM (SELECT e.id,e.created_at,jsonb_build_object('id',e.id,'action',e.action,'version',e.version,'createdAt',e.created_at,'actorUsername',actor.username) item FROM identity.moderation_events e LEFT JOIN community.profiles actor ON actor.id=e.actor_profile_id WHERE e.post_id=p.id ORDER BY e.created_at DESC,e.id DESC LIMIT 50) x),'[]'::jsonb))
    INTO result FROM community.posts p JOIN community.profiles pr ON pr.id=p.profile_id JOIN community.rooms r ON r.id=p.room_id WHERE p.id=p_post_id;
  IF result IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Post unavailable'; END IF;
  RETURN result;
END;
$$;

CREATE FUNCTION identity.email_available(p_email text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT 1 FROM identity.retired_emails r WHERE r.digest=identity.lifecycle_digest('email',lower(btrim(p_email))) AND r.expires_at>clock_timestamp());
$$;
REVOKE ALL ON FUNCTION identity.email_available(text) FROM PUBLIC;
COMMIT;

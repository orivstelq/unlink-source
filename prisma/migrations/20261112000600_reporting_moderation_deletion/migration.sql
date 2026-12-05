BEGIN;
ALTER TABLE community.posts ADD COLUMN hidden_at timestamptz(3), ADD COLUMN deleted_at timestamptz(3),
  ADD COLUMN purged_at timestamptz(3), ADD COLUMN moderation_version integer NOT NULL DEFAULT 0;
ALTER TABLE community.posts ADD CONSTRAINT posts_removal_state CHECK (
  moderation_version >= 0 AND (deleted_at IS NULL OR purged_at IS NOT NULL) AND
  (purged_at IS NULL OR hidden_at IS NOT NULL OR deleted_at IS NOT NULL)
);
CREATE INDEX posts_hidden_at_id_idx ON community.posts(hidden_at DESC, id DESC);
CREATE INDEX posts_purged_at_id_idx ON community.posts(purged_at, id);
-- Content credentials cannot retrieve retained hidden/deleted text even with raw SQL.
ALTER TABLE community.posts ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_visible_posts ON community.posts FOR SELECT USING (
  hidden_at IS NULL AND deleted_at IS NULL AND purged_at IS NULL AND
  EXISTS (SELECT 1 FROM community.rooms r WHERE r.id = room_id AND r.is_open)
);

CREATE TABLE identity.post_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid REFERENCES identity.accounts(id) ON DELETE SET NULL ON UPDATE CASCADE,
  post_id uuid NOT NULL REFERENCES community.posts(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason varchar(32) NOT NULL CHECK (reason IN ('harassment','hate_abuse','spam','privacy','impersonation','misinformation','other')),
  explanation varchar(1000),
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','dismissed','actioned','deleted')),
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_at timestamptz(3),
  CONSTRAINT post_reports_resolution CHECK ((status = 'pending') = (closed_at IS NULL)),
  CONSTRAINT post_reports_explanation CHECK (explanation IS NULL OR length(btrim(explanation)) > 0)
);
CREATE UNIQUE INDEX post_reports_active_unique ON identity.post_reports(account_id,post_id) WHERE status='pending';
CREATE INDEX post_reports_status_created_at_id_idx ON identity.post_reports(status,created_at DESC,id DESC);
CREATE INDEX post_reports_post_id_created_at_idx ON identity.post_reports(post_id,created_at DESC);
CREATE INDEX post_reports_account_id_idx ON identity.post_reports(account_id);
CREATE INDEX post_reports_closed_at_idx ON identity.post_reports(closed_at);
CREATE TABLE identity.reporting_limits (
  account_id uuid PRIMARY KEY REFERENCES identity.accounts(id) ON DELETE CASCADE ON UPDATE CASCADE,
  window_started_at timestamptz(3) NOT NULL,
  count integer NOT NULL CHECK (count BETWEEN 1 AND 10)
);
CREATE TABLE identity.moderator_memberships (
  account_id uuid PRIMARY KEY REFERENCES identity.accounts(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  enabled boolean NOT NULL,
  updated_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Historical public identifiers intentionally survive profile/report cleanup.
-- No private account IDs, snapshots, credentials, or free text enter audit rows.
CREATE TABLE identity.moderation_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES community.posts(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  actor_profile_id uuid,
  report_id uuid,
  action varchar(24) NOT NULL CHECK (action IN ('dismiss','hide','restore','author_delete','retention_purge')),
  version integer NOT NULL CHECK (version > 0),
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX moderation_events_created_at_id_idx ON identity.moderation_events(created_at DESC,id DESC);
CREATE INDEX moderation_events_post_id_created_at_idx ON identity.moderation_events(post_id,created_at DESC);
CREATE TABLE identity.moderator_access_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL,
  enabled boolean NOT NULL,
  reference varchar(64) NOT NULL CHECK (reference ~ '^[A-Z0-9][A-Z0-9-]{2,63}$'),
  operator_role varchar(63) NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX moderator_access_events_created_at_idx ON identity.moderator_access_events(created_at);
REVOKE ALL ON identity.post_reports, identity.reporting_limits, identity.moderator_memberships,
  identity.moderation_events, identity.moderator_access_events FROM PUBLIC;

CREATE FUNCTION identity.protect_audit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  -- Retention deletes require an actual owner login, never a SECURITY DEFINER caller.
  IF TG_OP='DELETE' AND OLD.created_at < CURRENT_TIMESTAMP - interval '365 days' AND
    session_user = (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) THEN RETURN OLD; END IF;
  RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='Audit records are append-only during retention';
END;
$$;
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON identity.moderation_events FOR EACH ROW EXECUTE FUNCTION identity.protect_audit();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON identity.moderation_events FOR EACH STATEMENT EXECUTE FUNCTION identity.protect_audit();
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON identity.moderator_access_events FOR EACH ROW EXECUTE FUNCTION identity.protect_audit();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON identity.moderator_access_events FOR EACH STATEMENT EXECUTE FUNCTION identity.protect_audit();

-- Internal helper only. No runtime role may call this or receive its private output.
CREATE FUNCTION identity.community_actor(p_session_id uuid,p_moderator boolean)
RETURNS TABLE(account_id uuid,profile_id uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; profile uuid; expiry timestamptz; permitted boolean;
BEGIN
  SELECT a.id,s.expires_at INTO actor,expiry FROM identity.accounts a JOIN identity.auth_sessions s ON s.user_id=a.id
    WHERE s.id=p_session_id AND a.email_verified FOR UPDATE OF a FOR SHARE OF s;
  IF actor IS NULL OR expiry <= clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Active confirmed session required'; END IF;
  SELECT ap.profile_id INTO profile FROM identity.account_profiles ap WHERE ap.account_id=actor FOR SHARE;
  IF profile IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL428',MESSAGE='Complete onboarding'; END IF;
  IF p_moderator THEN
    SELECT m.enabled INTO permitted FROM identity.moderator_memberships m WHERE m.account_id=actor FOR SHARE;
    IF permitted IS DISTINCT FROM true THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Moderator access required'; END IF;
  END IF;
  IF expiry <= clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Session expired'; END IF;
  RETURN QUERY SELECT actor,profile;
END;
$$;
CREATE FUNCTION community.report_post(p_session_id uuid,p_post_id uuid,p_reason text,p_explanation text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; target community.posts%ROWTYPE; instant timestamptz; quota identity.reporting_limits%ROWTYPE;
BEGIN
  SELECT a.account_id INTO actor FROM identity.community_actor(p_session_id,false) a;
  p_explanation := NULLIF(btrim(p_explanation),'');
  IF p_reason IS NULL OR p_reason NOT IN ('harassment','hate_abuse','spam','privacy','impersonation','misinformation','other') OR length(p_explanation)>1000 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid report'; END IF;
  SELECT p.* INTO target FROM community.posts p WHERE p.id=p_post_id FOR UPDATE;
  IF NOT EXISTS(SELECT 1 FROM identity.auth_sessions s WHERE s.id=p_session_id AND s.expires_at>clock_timestamp()) THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Session expired'; END IF;
  IF NOT FOUND OR target.deleted_at IS NOT NULL OR target.hidden_at IS NOT NULL OR target.purged_at IS NOT NULL OR
    NOT EXISTS(SELECT 1 FROM community.rooms r WHERE r.id=target.room_id AND r.is_open) THEN
    RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Post unavailable'; END IF;
  IF EXISTS(SELECT 1 FROM identity.post_reports r WHERE r.account_id=actor AND r.post_id=p_post_id AND r.status='pending') THEN RETURN false; END IF;
  instant := clock_timestamp();
  SELECT q.* INTO quota FROM identity.reporting_limits q WHERE q.account_id=actor;
  IF FOUND AND quota.window_started_at > instant-interval '1 hour' THEN
    IF quota.count>=10 THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Report limit reached'; END IF;
    UPDATE identity.reporting_limits SET count=count+1 WHERE account_id=actor;
  ELSE
    INSERT INTO identity.reporting_limits(account_id,window_started_at,count) VALUES(actor,instant,1)
      ON CONFLICT(account_id) DO UPDATE SET window_started_at=EXCLUDED.window_started_at,count=1;
  END IF;
  INSERT INTO identity.post_reports(account_id,post_id,reason,explanation) VALUES(actor,p_post_id,p_reason,p_explanation);
  RETURN true;
END;
$$;
CREATE FUNCTION community.delete_own_post(p_session_id uuid,p_post_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE author uuid; target community.posts%ROWTYPE; instant timestamptz;
BEGIN
  SELECT a.profile_id INTO author FROM identity.community_actor(p_session_id,false) a;
  SELECT p.* INTO target FROM community.posts p WHERE p.id=p_post_id FOR UPDATE;
  IF NOT EXISTS(SELECT 1 FROM identity.auth_sessions s WHERE s.id=p_session_id AND s.expires_at>clock_timestamp()) THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Session expired'; END IF;
  -- A missing post and another author's post have the same response.
  IF NOT FOUND OR target.profile_id<>author THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Post unavailable'; END IF;
  IF target.deleted_at IS NOT NULL THEN RETURN; END IF;
  instant := clock_timestamp();
  UPDATE community.posts SET title='[deleted]',body='[deleted]',deleted_at=instant,purged_at=COALESCE(purged_at,instant),moderation_version=moderation_version+1 WHERE id=p_post_id;
  UPDATE identity.post_reports SET explanation=NULL,status=CASE WHEN status='pending' THEN 'deleted' ELSE status END,closed_at=COALESCE(closed_at,instant) WHERE post_id=p_post_id;
  INSERT INTO identity.moderation_events(post_id,actor_profile_id,action,version) VALUES(p_post_id,author,'author_delete',target.moderation_version+1);
END;
$$;
CREATE FUNCTION community.moderation_access(p_session_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN PERFORM 1 FROM identity.community_actor(p_session_id,true); RETURN true; END;
$$;
CREATE FUNCTION community.moderate_post(p_session_id uuid,p_post_id uuid,p_action text,p_version integer,p_report_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; target community.posts%ROWTYPE; instant timestamptz;
BEGIN
  SELECT a.profile_id INTO actor FROM identity.community_actor(p_session_id,true) a;
  IF p_action IS NULL OR p_action NOT IN ('hide','restore','dismiss') OR p_version IS NULL OR p_version<0 OR
    (p_action='dismiss' AND p_report_id IS NULL) OR (p_action<>'dismiss' AND p_report_id IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid moderation action'; END IF;
  SELECT p.* INTO target FROM community.posts p WHERE p.id=p_post_id FOR UPDATE;
  IF NOT EXISTS(SELECT 1 FROM identity.auth_sessions s WHERE s.id=p_session_id AND s.expires_at>clock_timestamp()) THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Session expired'; END IF;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Post unavailable'; END IF;
  IF target.moderation_version<>p_version THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Review changed; reload before deciding'; END IF;
  IF target.deleted_at IS NOT NULL OR target.purged_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Post text removed'; END IF;
  instant := clock_timestamp();
  IF p_action='dismiss' THEN
    UPDATE identity.post_reports SET status='dismissed',closed_at=instant WHERE id=p_report_id AND post_id=p_post_id AND status='pending';
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Report already resolved'; END IF;
  ELSIF p_action='hide' THEN
    IF target.hidden_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Post already hidden'; END IF;
    UPDATE community.posts SET hidden_at=instant WHERE id=p_post_id;
    UPDATE identity.post_reports SET status='actioned',closed_at=instant WHERE post_id=p_post_id AND status='pending';
  ELSE
    IF target.hidden_at IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Post already visible'; END IF;
    UPDATE community.posts SET hidden_at=NULL WHERE id=p_post_id;
  END IF;
  UPDATE community.posts SET moderation_version=moderation_version+1 WHERE id=p_post_id;
  INSERT INTO identity.moderation_events(post_id,actor_profile_id,report_id,action,version) VALUES(p_post_id,actor,p_report_id,p_action,p_version+1);
END;
$$;

-- Offline owner-only assignment. Never accepts account IDs, names, domains or client flags.
CREATE FUNCTION identity.set_moderator(p_profile_id uuid,p_enabled boolean,p_reference text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
  IF session_user<>(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owner login required'; END IF;
  IF p_enabled IS NULL OR p_reference IS NULL OR p_reference !~ '^[A-Z0-9][A-Z0-9-]{2,63}$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Review reference required'; END IF;
  SELECT a.id INTO actor FROM identity.accounts a JOIN identity.account_profiles ap ON ap.account_id=a.id
    WHERE ap.profile_id=p_profile_id AND (NOT p_enabled OR a.email_verified) FOR UPDATE OF a;
  IF actor IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Confirmed onboarded target required'; END IF;
  INSERT INTO identity.moderator_memberships(account_id,enabled) VALUES(actor,p_enabled)
    ON CONFLICT(account_id) DO UPDATE SET enabled=EXCLUDED.enabled,updated_at=clock_timestamp();
  INSERT INTO identity.moderator_access_events(profile_id,enabled,reference,operator_role) VALUES(p_profile_id,p_enabled,p_reference,session_user);
END;
$$;

REVOKE ALL ON FUNCTION identity.protect_audit(),identity.community_actor(uuid,boolean),identity.set_moderator(uuid,boolean,text),
  community.report_post(uuid,uuid,text,text),community.delete_own_post(uuid,uuid),community.moderation_access(uuid),community.moderate_post(uuid,uuid,text,integer,uuid) FROM PUBLIC;

CREATE FUNCTION community.moderation_page(p_session_id uuid,p_view text,p_before timestamptz,p_before_id uuid,p_limit integer)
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
    RETURN QUERY SELECT e.id,e.created_at,p.id,p.title::text,''::text,pr.username::text,rm.name::text,NULL::text,NULL::text,e.action::text,actor.username::text,e.version
      FROM identity.moderation_events e JOIN community.posts p ON p.id=e.post_id JOIN community.profiles pr ON pr.id=p.profile_id JOIN community.rooms rm ON rm.id=p.room_id LEFT JOIN community.profiles actor ON actor.id=e.actor_profile_id
      WHERE p_before IS NULL OR (e.created_at,e.id)<(p_before,p_before_id) ORDER BY e.created_at DESC,e.id DESC LIMIT p_limit;
  END IF;
END;
$$;
CREATE FUNCTION community.moderation_review(p_session_id uuid,p_post_id uuid) RETURNS jsonb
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
-- Operator maintenance: each phase is capped and transactional; no account deletion.
CREATE FUNCTION identity.prune_community_retention(p_limit integer) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE target community.posts%ROWTYPE; redacted integer:=0; reports integer; events integer; access_events integer; posts integer;
BEGIN
  IF session_user<>(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owner login required'; END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid cleanup batch'; END IF;
  FOR target IN SELECT p.* FROM community.posts p WHERE p.hidden_at < CURRENT_TIMESTAMP-interval '90 days' AND p.purged_at IS NULL ORDER BY p.hidden_at,p.id LIMIT p_limit FOR UPDATE SKIP LOCKED LOOP
    UPDATE community.posts SET title='[removed]',body='[removed]',purged_at=clock_timestamp(),moderation_version=moderation_version+1 WHERE id=target.id;
    UPDATE identity.post_reports SET explanation=NULL,status=CASE WHEN status='pending' THEN 'actioned' ELSE status END,closed_at=COALESCE(closed_at,clock_timestamp()) WHERE post_id=target.id;
    INSERT INTO identity.moderation_events(post_id,action,version) VALUES(target.id,'retention_purge',target.moderation_version+1);
    redacted:=redacted+1;
  END LOOP;
  DELETE FROM identity.post_reports WHERE id IN (SELECT q.id FROM identity.post_reports q WHERE q.closed_at<CURRENT_TIMESTAMP-interval '90 days' ORDER BY q.closed_at LIMIT p_limit FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS reports=ROW_COUNT;
  DELETE FROM identity.moderation_events WHERE id IN (SELECT e.id FROM identity.moderation_events e WHERE e.created_at<CURRENT_TIMESTAMP-interval '365 days' ORDER BY e.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS events=ROW_COUNT;
  DELETE FROM identity.moderator_access_events WHERE id IN (SELECT e.id FROM identity.moderator_access_events e WHERE e.created_at<CURRENT_TIMESTAMP-interval '365 days' ORDER BY e.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS access_events=ROW_COUNT;
  DELETE FROM community.posts WHERE id IN (SELECT p.id FROM community.posts p WHERE p.purged_at<CURRENT_TIMESTAMP-interval '365 days'
    AND NOT EXISTS(SELECT 1 FROM identity.post_reports q WHERE q.post_id=p.id) AND NOT EXISTS(SELECT 1 FROM identity.moderation_events e WHERE e.post_id=p.id)
    ORDER BY p.purged_at,p.id LIMIT p_limit FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS posts=ROW_COUNT;
  RETURN jsonb_build_object('redactedPosts',redacted,'expiredReports',reports,'expiredActions',events,'expiredAccessEvents',access_events,'removedTombstones',posts);
END;
$$;
REVOKE ALL ON FUNCTION community.moderation_page(uuid,text,timestamptz,uuid,integer),community.moderation_review(uuid,uuid),identity.prune_community_retention(integer) FROM PUBLIC;
COMMIT;

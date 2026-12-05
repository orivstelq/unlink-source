BEGIN;
CREATE OR REPLACE FUNCTION community.report_post(p_session_id uuid,p_post_id uuid,p_reason text,p_explanation text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; target community.posts%ROWTYPE; instant timestamptz; quota identity.reporting_limits%ROWTYPE;
BEGIN
  SELECT a.account_id INTO actor FROM identity.community_actor(p_session_id,false) a;
  p_explanation := NULLIF(btrim(p_explanation),'');
  IF p_reason IS NULL OR p_reason NOT IN ('harassment','hate_abuse','spam','privacy','impersonation','misinformation','other') OR length(p_explanation)>1000 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid report'; END IF;
  SELECT p.* INTO target FROM community.posts p WHERE p.id=p_post_id FOR UPDATE;
  IF NOT EXISTS(SELECT 1 FROM identity.auth_sessions s WHERE s.id=p_session_id AND s.expires_at>clock_timestamp()) THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Session expired'; END IF;
  IF target.id IS NULL OR NOT community.public_item_visible(p_post_id) OR target.deleted_at IS NOT NULL OR target.hidden_at IS NOT NULL OR target.purged_at IS NOT NULL OR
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
CREATE OR REPLACE FUNCTION community.moderate_post(p_session_id uuid,p_post_id uuid,p_action text,p_version integer,p_report_id uuid)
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
  IF p_action='restore' AND target.is_reply AND NOT EXISTS(SELECT 1 FROM community.posts r WHERE r.id=target.root_post_id AND community.public_item_visible(r.id)) THEN RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Thread unavailable'; END IF;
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
CREATE OR REPLACE FUNCTION community.moderation_review(p_session_id uuid,p_post_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  PERFORM 1 FROM identity.community_actor(p_session_id,true);
  SELECT jsonb_build_object('post',jsonb_build_object('isReply',p.is_reply,'rootPostId',p.root_post_id,'id',p.id,'title',p.title,'body',p.body,'username',pr.username,'roomName',r.name,
    'hiddenAt',p.hidden_at,'deletedAt',p.deleted_at,'purgedAt',p.purged_at,'version',p.moderation_version),
    'reports',COALESCE((SELECT jsonb_agg(x.item ORDER BY x.created_at DESC,x.id DESC) FROM (SELECT q.id,q.created_at,jsonb_build_object('id',q.id,'reason',q.reason,'explanation',q.explanation,'status',q.status,'createdAt',q.created_at) item FROM identity.post_reports q WHERE q.post_id=p.id ORDER BY q.created_at DESC,q.id DESC LIMIT 50) x),'[]'::jsonb),
    'history',COALESCE((SELECT jsonb_agg(x.item ORDER BY x.created_at DESC,x.id DESC) FROM (SELECT e.id,e.created_at,jsonb_build_object('id',e.id,'action',e.action,'version',e.version,'createdAt',e.created_at,'actorUsername',actor.username) item FROM identity.moderation_events e LEFT JOIN community.profiles actor ON actor.id=e.actor_profile_id WHERE e.post_id=p.id ORDER BY e.created_at DESC,e.id DESC LIMIT 50) x),'[]'::jsonb))
    INTO result FROM community.posts p JOIN community.profiles pr ON pr.id=p.profile_id JOIN community.rooms r ON r.id=p.room_id WHERE p.id=p_post_id;
  IF result IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Post unavailable'; END IF;
  RETURN result;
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
  DELETE FROM identity.item_likes WHERE account_id=p_account_id;
  DELETE FROM identity.saved_posts WHERE account_id=p_account_id;
  DELETE FROM identity.interaction_limits WHERE account_id=p_account_id;
  -- Thread/root FKs detach others' replies; the DELETE trigger records a non-identifying closure time.
  DELETE FROM identity.accounts WHERE id=p_account_id;
END;
$$;
CREATE OR REPLACE FUNCTION identity.retention_batch(p_limit integer,p_dry_run boolean,p_now timestamptz,p_scope text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE target community.posts%ROWTYPE; counts jsonb:='{}'; n integer; v_epoch bigint;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 OR p_dry_run IS NULL OR p_now IS NULL OR p_now>clock_timestamp() OR p_scope IS NULL OR p_scope NOT IN('all','community','receipts') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid retention parameters'; END IF;
  IF NOT pg_try_advisory_xact_lock(1936617316,1701737588) THEN RETURN jsonb_build_object('status','busy','dryRun',p_dry_run,'counts','{}'::jsonb); END IF;
  IF p_scope IN('all','community') THEN
    n:=0;
    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT id FROM community.posts WHERE hidden_at<=p_now-interval '90 days' AND purged_at IS NULL LIMIT p_limit) x;
    ELSE
      FOR target IN SELECT p.* FROM community.posts p WHERE p.hidden_at<=p_now-interval '90 days' AND p.purged_at IS NULL ORDER BY p.hidden_at,p.id LIMIT p_limit FOR UPDATE SKIP LOCKED LOOP
        UPDATE community.posts SET title='[removed]',body='[removed]',purged_at=p_now,moderation_version=moderation_version+1 WHERE id=target.id;
        INSERT INTO identity.moderation_events(post_id,action,version,created_at) VALUES(target.id,'retention_purge',target.moderation_version+1,p_now);n:=n+1;
      END LOOP;
    END IF;
    counts:=counts||jsonb_build_object('redactedPosts',n);
    -- Closed threads preserve unrelated replies, then redact their text after 90 days.
    IF p_dry_run THEN
      SELECT count(*) INTO n FROM(SELECT p.id FROM community.posts p LEFT JOIN community.posts root ON root.id=p.root_post_id
       WHERE p.is_reply AND p.purged_at IS NULL AND (p.thread_removed_at<=p_now-interval '90 days' OR root.deleted_at<=p_now-interval '90 days' OR root.hidden_at<=p_now-interval '90 days') LIMIT p_limit)x;
    ELSE
      n:=0;
      FOR target IN SELECT p.* FROM community.posts p LEFT JOIN community.posts root ON root.id=p.root_post_id
       WHERE p.is_reply AND p.purged_at IS NULL AND (p.thread_removed_at<=p_now-interval '90 days' OR root.deleted_at<=p_now-interval '90 days' OR root.hidden_at<=p_now-interval '90 days')
       ORDER BY p.created_at,p.id LIMIT p_limit FOR UPDATE OF p SKIP LOCKED LOOP
        UPDATE community.posts SET title='[removed]',body='[removed]',hidden_at=COALESCE(hidden_at,p_now),purged_at=p_now,moderation_version=moderation_version+1 WHERE id=target.id;
        UPDATE identity.post_reports SET explanation=NULL,status=CASE WHEN status='pending' THEN 'actioned' ELSE status END,closed_at=COALESCE(closed_at,p_now) WHERE post_id=target.id;
        INSERT INTO identity.moderation_events(post_id,action,version,created_at) VALUES(target.id,'retention_purge',target.moderation_version+1,p_now); n:=n+1;
      END LOOP;
    END IF;
    counts:=counts||jsonb_build_object('redactedClosedReplies',n);

    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT id FROM identity.post_reports WHERE closed_at<=p_now-interval '90 days' LIMIT p_limit)x;
    ELSE DELETE FROM identity.post_reports WHERE id IN(SELECT id FROM identity.post_reports WHERE closed_at<=p_now-interval '90 days' ORDER BY closed_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT; END IF;
    counts:=counts||jsonb_build_object('expiredReports',n);
    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT id FROM identity.moderation_events WHERE created_at<=p_now-interval '365 days' LIMIT p_limit)x;
    ELSE DELETE FROM identity.moderation_events WHERE id IN(SELECT id FROM identity.moderation_events WHERE created_at<=p_now-interval '365 days' ORDER BY created_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT; END IF;
    counts:=counts||jsonb_build_object('expiredActions',n);
    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT id FROM identity.moderator_access_events WHERE created_at<=p_now-interval '365 days' LIMIT p_limit)x;
    ELSE DELETE FROM identity.moderator_access_events WHERE id IN(SELECT id FROM identity.moderator_access_events WHERE created_at<=p_now-interval '365 days' ORDER BY created_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT; END IF;
    counts:=counts||jsonb_build_object('expiredAccessEvents',n);
    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT p.id FROM community.posts p WHERE p.purged_at<=p_now-interval '365 days' AND NOT EXISTS(SELECT 1 FROM identity.post_reports q WHERE q.post_id=p.id) AND NOT EXISTS(SELECT 1 FROM identity.moderation_events e WHERE e.post_id=p.id) LIMIT p_limit)x;
    ELSE DELETE FROM community.posts WHERE id IN(SELECT p.id FROM community.posts p WHERE p.purged_at<=p_now-interval '365 days' AND NOT EXISTS(SELECT 1 FROM identity.post_reports q WHERE q.post_id=p.id) AND NOT EXISTS(SELECT 1 FROM identity.moderation_events e WHERE e.post_id=p.id) ORDER BY p.purged_at,p.id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT; END IF;
    counts:=counts||jsonb_build_object('removedTombstones',n);
  END IF;
  IF p_scope IN('all','receipts') THEN
    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT account_id FROM identity.post_submissions WHERE expires_at<=p_now LIMIT p_limit)x;
    ELSE DELETE FROM identity.post_submissions WHERE(account_id,request_id) IN(SELECT account_id,request_id FROM identity.post_submissions WHERE expires_at<=p_now ORDER BY expires_at,account_id,request_id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT; END IF;
    counts:=counts||jsonb_build_object('expiredPostReceipts',n);
  END IF;
  IF p_scope='all' THEN
    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT account_id FROM identity.interaction_limits WHERE window_started_at<=p_now-interval '24 hours' LIMIT p_limit)x;
    ELSE DELETE FROM identity.interaction_limits WHERE account_id IN(SELECT account_id FROM identity.interaction_limits WHERE window_started_at<=p_now-interval '24 hours' ORDER BY window_started_at,account_id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT; END IF;
    counts:=counts||jsonb_build_object('expiredInteractionCounters',n);

    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT id FROM identity.auth_sessions WHERE expires_at<=p_now LIMIT p_limit)x;
    ELSE DELETE FROM identity.auth_sessions WHERE id IN(SELECT id FROM identity.auth_sessions WHERE expires_at<=p_now ORDER BY expires_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT; END IF;
    counts:=counts||jsonb_build_object('expiredSessions',n);
    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT id FROM identity.auth_verification_tokens WHERE expires_at<=p_now LIMIT p_limit)x;
    ELSE DELETE FROM identity.auth_verification_tokens WHERE id IN(SELECT id FROM identity.auth_verification_tokens WHERE expires_at<=p_now ORDER BY expires_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT; END IF;
    counts:=counts||jsonb_build_object('expiredRecoveryTokens',n);
    v_epoch:=(extract(epoch FROM(p_now-interval '24 hours'))*1000)::bigint;
    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT id FROM identity.auth_rate_limits WHERE last_request<=v_epoch LIMIT p_limit)x;
    ELSE DELETE FROM identity.auth_rate_limits WHERE id IN(SELECT id FROM identity.auth_rate_limits WHERE last_request<=v_epoch ORDER BY last_request,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT; END IF;
    counts:=counts||jsonb_build_object('expiredAuthCounters',n);
    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT account_id FROM identity.deletion_attempts WHERE window_started_at<=p_now-interval '24 hours' LIMIT p_limit)x;
    ELSE DELETE FROM identity.deletion_attempts WHERE account_id IN(SELECT account_id FROM identity.deletion_attempts WHERE window_started_at<=p_now-interval '24 hours' ORDER BY window_started_at,account_id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT; END IF;
    counts:=counts||jsonb_build_object('expiredDeletionCounters',n);
    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT digest FROM identity.retired_emails WHERE expires_at<=p_now LIMIT p_limit)x;
    ELSE DELETE FROM identity.retired_emails WHERE digest IN(SELECT digest FROM identity.retired_emails WHERE expires_at<=p_now ORDER BY expires_at,digest LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT; END IF;
    counts:=counts||jsonb_build_object('expiredEmailReservations',n);
    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT digest FROM identity.retired_usernames WHERE expires_at<=p_now LIMIT p_limit)x;
    ELSE DELETE FROM identity.retired_usernames WHERE digest IN(SELECT digest FROM identity.retired_usernames WHERE expires_at<=p_now ORDER BY expires_at,digest LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT; END IF;
    counts:=counts||jsonb_build_object('expiredUsernameReservations',n);
    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT id FROM identity.deletion_ledger WHERE request_digest IS NOT NULL AND retry_until<=p_now LIMIT p_limit)x;
    ELSE UPDATE identity.deletion_ledger SET request_digest=NULL WHERE id IN(SELECT id FROM identity.deletion_ledger WHERE request_digest IS NOT NULL AND retry_until<=p_now ORDER BY retry_until,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT; END IF;
    counts:=counts||jsonb_build_object('clearedDeletionRetryProofs',n);
    IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT id FROM identity.deletion_ledger WHERE expires_at<=p_now LIMIT p_limit)x;
    ELSE DELETE FROM identity.deletion_ledger WHERE id IN(SELECT id FROM identity.deletion_ledger WHERE expires_at<=p_now ORDER BY expires_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT; END IF;
    counts:=counts||jsonb_build_object('expiredDeletionRecords',n);
  END IF;
  RETURN jsonb_build_object('status','completed','dryRun',p_dry_run,'asOf',p_now,'counts',counts);
END;
$$;
COMMIT;

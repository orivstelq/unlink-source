BEGIN;
CREATE INDEX deletion_attempts_window_started_at_account_id_idx ON identity.deletion_attempts(window_started_at,account_id);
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

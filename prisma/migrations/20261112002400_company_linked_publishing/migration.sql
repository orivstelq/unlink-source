BEGIN;
ALTER TABLE community.posts ADD COLUMN company_id uuid REFERENCES community.companies(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE community.posts ADD CONSTRAINT posts_company_root CHECK(NOT is_reply OR company_id IS NULL);
CREATE INDEX posts_company_created_id_idx ON community.posts(company_id,created_at DESC,id DESC);
CREATE FUNCTION community.publish_post(
  p_session_id uuid, p_room_slug text, p_title text, p_body text, p_request_id uuid, p_company_slug text
) RETURNS TABLE (id uuid, created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid;
  author uuid;
  room uuid;
  open_room boolean;
  session_expiry timestamptz;
  instant timestamptz;
  digest text;
  receipt identity.post_submissions%ROWTYPE;
  quota identity.posting_limits%ROWTYPE;
  published uuid; company uuid; company_status text;
  whitespace text := E' \t\n\r\f\013' || U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
  p_title := btrim(p_title, whitespace);
  p_body := btrim(p_body, whitespace);
  IF p_request_id IS NULL OR p_room_slug IS NULL OR p_room_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR length(p_room_slug) > 40 OR
     p_title IS NULL OR p_body IS NULL OR length(p_title) NOT BETWEEN 1 AND 150 OR length(p_body) NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid post';
  END IF;
  -- Serialize per account across sessions and processes. Session/room/map locks
  -- prevent revocation or ownership/policy changes racing a successful write.
  SELECT a.id, s.expires_at INTO actor, session_expiry
    FROM identity.accounts a JOIN identity.auth_sessions s ON s.user_id = a.id
    WHERE s.id = p_session_id AND a.email_verified
    FOR UPDATE OF a FOR SHARE OF s;
  instant := clock_timestamp();
  IF actor IS NULL OR session_expiry <= instant THEN
    RAISE EXCEPTION USING ERRCODE = '28000', MESSAGE = 'Active confirmed session required';
  END IF;
  SELECT ap.profile_id INTO author FROM identity.account_profiles ap WHERE ap.account_id = actor FOR SHARE;
  IF author IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'UL428', MESSAGE = 'Complete onboarding'; END IF;
  SELECT r.id, r.is_open INTO room, open_room FROM community.rooms r WHERE r.slug = p_room_slug FOR SHARE;
  IF room IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'UL404', MESSAGE = 'Room unavailable'; END IF;
  IF NOT open_room THEN RAISE EXCEPTION USING ERRCODE = 'UL403', MESSAGE = 'Room unavailable'; END IF;

  IF p_company_slug IS NOT NULL THEN
    IF length(p_company_slug)>80 OR p_company_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid company'; END IF;
    SELECT c.id,c.status INTO company,company_status FROM community.companies c WHERE c.slug=p_company_slug FOR SHARE;
    IF company IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Company unavailable'; END IF;
  END IF;
  digest := encode(sha256(convert_to((CASE WHEN company IS NULL THEN jsonb_build_array(room,p_title,p_body) ELSE jsonb_build_array(room,p_title,p_body,company) END)::text, 'UTF8')), 'hex');
  DELETE FROM identity.post_submissions ps WHERE ps.account_id = actor AND ps.expires_at <= instant;
  SELECT ps.* INTO receipt FROM identity.post_submissions ps WHERE ps.account_id = actor AND ps.request_id = p_request_id;
  IF FOUND THEN
    IF receipt.payload_hash <> digest THEN RAISE EXCEPTION USING ERRCODE = 'UL409', MESSAGE = 'Retry payload changed'; END IF;
    IF receipt.post_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'UL410', MESSAGE = 'Post unavailable'; END IF;
    RETURN QUERY SELECT receipt.post_id, false;
    RETURN;
  END IF;
  IF company IS NOT NULL AND company_status<>'active' THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Company unavailable for new associations'; END IF;
  SELECT pl.* INTO quota FROM identity.posting_limits pl WHERE pl.account_id = actor;
  IF FOUND AND quota.window_started_at > instant - interval '60 seconds' THEN
    IF quota.count >= 5 THEN RAISE EXCEPTION USING ERRCODE = 'UL429', MESSAGE = 'Posting limit reached'; END IF;
    UPDATE identity.posting_limits SET count = count + 1 WHERE account_id = actor;
  ELSE
    INSERT INTO identity.posting_limits(account_id, window_started_at, count) VALUES (actor, instant, 1)
      ON CONFLICT (account_id) DO UPDATE SET window_started_at = EXCLUDED.window_started_at, count = 1;
  END IF;
  INSERT INTO community.posts(profile_id, room_id, title, body,company_id) VALUES (author, room, p_title, p_body,company) RETURNING community.posts.id INTO published;
  INSERT INTO identity.post_submissions(account_id, request_id, post_id, payload_hash, created_at, expires_at)
    VALUES (actor, p_request_id, published, digest, instant, instant + interval '24 hours');
  RETURN QUERY SELECT published, true;
END;
$$;
CREATE OR REPLACE FUNCTION community.publish_post(p_session_id uuid,p_room_slug text,p_title text,p_body text,p_request_id uuid)
RETURNS TABLE(id uuid,created boolean) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$ SELECT * FROM community.publish_post(p_session_id,p_room_slug,p_title,p_body,p_request_id,NULL); $$;
REVOKE ALL ON FUNCTION community.publish_post(uuid,text,text,text,uuid,text) FROM PUBLIC;
COMMIT;

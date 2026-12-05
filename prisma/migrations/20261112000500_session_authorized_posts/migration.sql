BEGIN;

ALTER TABLE community.rooms ADD COLUMN is_open boolean NOT NULL DEFAULT true;
-- JS trim whitespace, including Unicode spaces; varchar already bounds lengths.
ALTER TABLE community.posts ADD CONSTRAINT posts_visible_text CHECK (
  btrim(title, E' \t\n\r\f\013' || U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> '' AND
  btrim(body, E' \t\n\r\f\013' || U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> ''
);
CREATE TABLE identity.post_submissions (
  account_id uuid NOT NULL,
  request_id uuid NOT NULL,
  post_id uuid,
  payload_hash char(64) NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at timestamptz(3) NOT NULL,
  CONSTRAINT post_submissions_pkey PRIMARY KEY (account_id, request_id),
  CONSTRAINT post_submissions_account_id_fkey FOREIGN KEY (account_id) REFERENCES identity.accounts(id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT post_submissions_post_id_fkey FOREIGN KEY (post_id) REFERENCES community.posts(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT post_submissions_expiry CHECK (expires_at > created_at),
  CONSTRAINT post_submissions_hash CHECK (payload_hash ~ '^[0-9a-f]{64}$')
);
CREATE INDEX post_submissions_expires_at_idx ON identity.post_submissions(expires_at);
CREATE INDEX post_submissions_post_id_idx ON identity.post_submissions(post_id);
CREATE TABLE identity.posting_limits (
  account_id uuid NOT NULL,
  window_started_at timestamptz(3) NOT NULL,
  count integer NOT NULL,
  CONSTRAINT posting_limits_pkey PRIMARY KEY (account_id),
  CONSTRAINT posting_limits_account_id_fkey FOREIGN KEY (account_id) REFERENCES identity.accounts(id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT posting_limits_count CHECK (count BETWEEN 1 AND 5)
);
REVOKE ALL ON identity.post_submissions, identity.posting_limits FROM PUBLIC;

-- The only publishing capability. A private session ID is a server-held capability,
-- not a client-supplied author. All actor, ownership, room and quota checks live here.
CREATE FUNCTION community.publish_post(
  p_session_id uuid, p_room_slug text, p_title text, p_body text, p_request_id uuid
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
  published uuid;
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

  digest := encode(sha256(convert_to(jsonb_build_array(room, p_title, p_body)::text, 'UTF8')), 'hex');
  DELETE FROM identity.post_submissions ps WHERE ps.account_id = actor AND ps.expires_at <= instant;
  SELECT ps.* INTO receipt FROM identity.post_submissions ps WHERE ps.account_id = actor AND ps.request_id = p_request_id;
  IF FOUND THEN
    IF receipt.payload_hash <> digest THEN RAISE EXCEPTION USING ERRCODE = 'UL409', MESSAGE = 'Retry payload changed'; END IF;
    IF receipt.post_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'UL410', MESSAGE = 'Post unavailable'; END IF;
    RETURN QUERY SELECT receipt.post_id, false;
    RETURN;
  END IF;
  SELECT pl.* INTO quota FROM identity.posting_limits pl WHERE pl.account_id = actor;
  IF FOUND AND quota.window_started_at > instant - interval '60 seconds' THEN
    IF quota.count >= 5 THEN RAISE EXCEPTION USING ERRCODE = 'UL429', MESSAGE = 'Posting limit reached'; END IF;
    UPDATE identity.posting_limits SET count = count + 1 WHERE account_id = actor;
  ELSE
    INSERT INTO identity.posting_limits(account_id, window_started_at, count) VALUES (actor, instant, 1)
      ON CONFLICT (account_id) DO UPDATE SET window_started_at = EXCLUDED.window_started_at, count = 1;
  END IF;
  INSERT INTO community.posts(profile_id, room_id, title, body) VALUES (author, room, p_title, p_body) RETURNING community.posts.id INTO published;
  INSERT INTO identity.post_submissions(account_id, request_id, post_id, payload_hash, created_at, expires_at)
    VALUES (actor, p_request_id, published, digest, instant, instant + interval '24 hours');
  RETURN QUERY SELECT published, true;
END;
$$;
REVOKE ALL ON FUNCTION community.publish_post(uuid, text, text, text, uuid) FROM PUBLIC;
COMMIT;

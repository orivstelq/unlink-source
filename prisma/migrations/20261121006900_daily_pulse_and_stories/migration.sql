BEGIN;

CREATE TABLE community.pulse_polls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day date NOT NULL UNIQUE,
  question varchar(160) NOT NULL CHECK (community.interview_text_valid(question, 1, 160)),
  options text[] NOT NULL CHECK (cardinality(options) BETWEEN 2 AND 4),
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  withdrawn boolean NOT NULL DEFAULT false
);
CREATE TABLE identity.pulse_votes (
  poll_id uuid NOT NULL REFERENCES community.pulse_polls(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,
  choice integer NOT NULL CHECK (choice BETWEEN 1 AND 4),
  PRIMARY KEY (poll_id, account_id)
);
CREATE INDEX pulse_votes_account_idx ON identity.pulse_votes(account_id);
ALTER TABLE community.pulse_polls ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.pulse_votes ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION community.pulse_read(p_session uuid, p_before date, p_today_only boolean)
RETURNS TABLE(id uuid, day date, question varchar, options text[], active boolean, voted boolean, results integer[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; utc_day date := (clock_timestamp() AT TIME ZONE 'UTC')::date;
BEGIN
  SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
  RETURN QUERY
    SELECT p.id, p.day, p.question, p.options, p.day=utc_day,
      EXISTS (SELECT 1 FROM identity.pulse_votes v WHERE v.poll_id=p.id AND v.account_id=actor),
      CASE WHEN p.day<utc_day AND tally.total>=10 AND tally.smallest>=3 THEN tally.shares END
    FROM community.pulse_polls p
    LEFT JOIN LATERAL (
      SELECT sum(counted.n) AS total, min(counted.n) FILTER (WHERE counted.n>0) AS smallest,
        array_agg((5*round(20*counted.n::numeric/nullif(counted.total,0)))::integer ORDER BY counted.choice) AS shares
      FROM (
        SELECT c.choice, count(v.choice) AS n, sum(count(v.choice)) OVER () AS total
        FROM generate_series(1,cardinality(p.options)) c(choice)
        LEFT JOIN identity.pulse_votes v ON v.poll_id=p.id AND v.choice=c.choice
        GROUP BY c.choice
      ) counted
    ) tally ON p.day<utc_day
    WHERE NOT p.withdrawn AND (
      (p_today_only AND p.day=utc_day) OR
      (NOT p_today_only AND p.day<utc_day AND (p_before IS NULL OR p.day<p_before))
    )
    ORDER BY p.day DESC LIMIT 15;
END; $$;

CREATE FUNCTION community.pulse_vote(p_session uuid, p_poll uuid, p_choice integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; poll community.pulse_polls%ROWTYPE; previous integer;
BEGIN
  SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
  SELECT * INTO poll FROM community.pulse_polls p WHERE p.id=p_poll FOR SHARE;
  IF poll.id IS NULL OR poll.withdrawn OR poll.day>(clock_timestamp() AT TIME ZONE 'UTC')::date THEN
    RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Poll unavailable';
  END IF;
  IF p_choice IS NULL OR p_choice NOT BETWEEN 1 AND cardinality(poll.options) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid choice';
  END IF;
  SELECT v.choice INTO previous FROM identity.pulse_votes v WHERE v.poll_id=p_poll AND v.account_id=actor;
  IF previous=p_choice THEN RETURN; END IF;
  IF previous IS NOT NULL OR poll.day<>(clock_timestamp() AT TIME ZONE 'UTC')::date THEN
    RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Vote cannot be changed or poll is closed';
  END IF;
  INSERT INTO identity.pulse_votes(poll_id,account_id,choice) VALUES (p_poll,actor,p_choice);
END; $$;

CREATE FUNCTION community.pulse_admin_list(p_session uuid, p_before date)
RETURNS TABLE(day date, question varchar, options text[], version integer, withdrawn boolean, editable boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM 1 FROM identity.community_actor(p_session,true);
  RETURN QUERY SELECT p.day,p.question,p.options,p.version,p.withdrawn,
    p.day>(clock_timestamp() AT TIME ZONE 'UTC')::date AND NOT p.withdrawn
    FROM community.pulse_polls p WHERE p_before IS NULL OR p.day<p_before ORDER BY p.day DESC LIMIT 15;
END; $$;

CREATE FUNCTION community.pulse_manage(p_session uuid, p_day date, p_version integer, p_question text, p_options text[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE utc_day date;
BEGIN
  PERFORM 1 FROM identity.community_actor(p_session,true);
  IF p_day IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Date required'; END IF;
  IF p_question IS NULL AND p_options IS NULL AND p_version>=0 THEN
    UPDATE community.pulse_polls p SET withdrawn=true,version=version+1
      WHERE p.day=p_day AND p.version=p_version AND NOT p.withdrawn;
  ELSE
    IF NOT coalesce(community.interview_text_valid(p_question,1,160),false) OR
      p_options IS NULL OR cardinality(p_options) NOT BETWEEN 2 AND 4 OR
      EXISTS (SELECT 1 FROM unnest(p_options) c(value) WHERE NOT coalesce(community.interview_text_valid(value,1,70),false)) OR
      (SELECT count(DISTINCT lower(btrim(value))) FROM unnest(p_options) c(value))<>cardinality(p_options)
    THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid question or options'; END IF;
    IF p_version IS NULL THEN
      utc_day := (clock_timestamp() AT TIME ZONE 'UTC')::date;
      IF p_day<utc_day OR p_day>utc_day+90 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Choose a date within 90 days';
      END IF;
      INSERT INTO community.pulse_polls(day,question,options) VALUES (p_day,p_question,p_options)
        ON CONFLICT DO NOTHING;
    ELSE
      UPDATE community.pulse_polls p SET question=p_question,options=p_options,version=version+1
        WHERE p.day=p_day AND p.version=p_version AND NOT p.withdrawn
          AND p.day>(clock_timestamp() AT TIME ZONE 'UTC')::date;
    END IF;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Poll date or version conflicts'; END IF;
END; $$;

CREATE TABLE community.stories (
  post_id uuid PRIMARY KEY REFERENCES community.posts(id) ON DELETE CASCADE,
  category varchar(24) NOT NULL CHECK (category IN ('confessions','interviews','culture','decisions','day-in-the-life')),
  created_at timestamptz(3) NOT NULL
);
CREATE INDEX stories_created_idx ON community.stories(created_at DESC,post_id DESC);
CREATE INDEX stories_category_created_idx ON community.stories(category,created_at DESC,post_id DESC);
ALTER TABLE community.stories ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION community.publish_story(p_session uuid, p_room text, p_title text, p_body text, p_category text, p_request uuid)
RETURNS TABLE(id uuid, created boolean) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE post_id uuid; is_new boolean; signature text; previous text;
BEGIN
  IF p_category IS NULL OR p_category NOT IN ('confessions','interviews','culture','decisions','day-in-the-life') OR
     NOT coalesce(community.interview_text_valid(p_title,1,100),false) OR
     NOT coalesce(community.interview_text_valid(p_body,1,1000),false)
  THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid story'; END IF;
  signature:=encode(sha256(convert_to(jsonb_build_array('story',p_room,p_title,p_body,p_category)::text,'UTF8')),'hex');
  SELECT x.id,x.created INTO post_id,is_new
    FROM community.publish_post_before_structured(p_session,p_room,p_title,p_body,p_request,NULL) x;
  IF is_new THEN
    INSERT INTO community.stories(post_id,category,created_at)
      SELECT p.id,p_category,p.created_at FROM community.posts p WHERE p.id=post_id;
    UPDATE identity.post_submissions q SET structured_hash=signature FROM identity.auth_sessions s
      WHERE s.id=p_session AND s.user_id=q.account_id AND q.request_id=p_request;
  ELSE
    SELECT q.structured_hash INTO previous FROM identity.post_submissions q
      JOIN identity.auth_sessions s ON s.user_id=q.account_id WHERE s.id=p_session AND q.request_id=p_request;
    IF previous IS DISTINCT FROM signature THEN
      RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Story submission changed';
    END IF;
    IF NOT community.public_item_visible(post_id) THEN
      RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Story unavailable';
    END IF;
  END IF;
  RETURN QUERY SELECT post_id,is_new;
END; $$;

CREATE FUNCTION community.story_page(p_category text, p_before timestamptz, p_post uuid, p_limit integer)
RETURNS TABLE(id uuid, created_at timestamptz, category varchar)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT s.post_id,s.created_at,s.category FROM community.stories s
  WHERE p_limit BETWEEN 1 AND 7 AND (p_before IS NULL)=(p_post IS NULL)
    AND (p_category IS NULL OR s.category=p_category)
    AND (p_before IS NULL OR (s.created_at,s.post_id)<(p_before,p_post))
    AND community.public_item_visible(s.post_id)
  ORDER BY s.created_at DESC,s.post_id DESC LIMIT greatest(0,least(coalesce(p_limit,0),7))
$$;

REVOKE ALL ON community.pulse_polls,identity.pulse_votes,community.stories FROM PUBLIC;
REVOKE ALL ON FUNCTION community.pulse_read(uuid,date,boolean),community.pulse_vote(uuid,uuid,integer),
  community.pulse_admin_list(uuid,date),community.pulse_manage(uuid,date,integer,text,text[]),
  community.publish_story(uuid,text,text,text,text,uuid),community.story_page(text,timestamptz,uuid,integer) FROM PUBLIC;
COMMIT;

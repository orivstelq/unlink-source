BEGIN;
CREATE TABLE community.open_loops (
  post_id uuid PRIMARY KEY REFERENCES community.posts(id) ON DELETE CASCADE,
  state varchar(8) NOT NULL CHECK (state IN ('pending','updated','resolved')),
  note varchar(1000),
  version integer NOT NULL CHECK (version > 0),
  updated_at timestamptz(3) NOT NULL,
  CHECK (note IS NULL OR (state<>'pending' AND community.interview_text_valid(note,1,1000)))
);
CREATE INDEX open_loops_state_updated_idx ON community.open_loops(state,updated_at DESC,post_id DESC);
CREATE INDEX open_loops_updated_idx ON community.open_loops(updated_at DESC,post_id DESC);
CREATE TABLE identity.discussion_follows (
  account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,
  post_id uuid NOT NULL REFERENCES community.posts(id) ON DELETE CASCADE,
  start_version integer NOT NULL CHECK (start_version>=0),
  seen_version integer NOT NULL CHECK (seen_version>=start_version),
  PRIMARY KEY(account_id,post_id)
);
CREATE INDEX discussion_follows_post_idx ON identity.discussion_follows(post_id);
ALTER TABLE community.open_loops ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.discussion_follows ENABLE ROW LEVEL SECURITY;

-- Crossroads keeps its native, report-snapshotted follow-up and editor.
CREATE FUNCTION community.crossroads_loop_state(p_follow_up jsonb) RETURNS varchar
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN p_follow_up IS NULL OR p_follow_up='null'::jsonb THEN 'pending'
    WHEN p_follow_up->>'outcome'='made_decision' THEN 'resolved' ELSE 'updated' END::varchar
$$;
INSERT INTO community.open_loops(post_id,state,version,updated_at)
  SELECT s.post_id,community.crossroads_loop_state(s.metadata->'followUp'),1,
    coalesce(s.follow_up_edited_at,s.updated_at)
  FROM community.structured_posts s JOIN community.posts p ON p.id=s.post_id
  WHERE s.kind='crossroads' AND s.metadata->'followUp' IS NOT NULL AND s.metadata->'followUp'<>'null'::jsonb
    AND p.deleted_at IS NULL AND p.purged_at IS NULL;

CREATE FUNCTION identity.sync_crossroads_loop() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.kind='crossroads' AND nullif(OLD.metadata->'followUp','null'::jsonb)
      IS DISTINCT FROM nullif(NEW.metadata->'followUp','null'::jsonb) THEN
    INSERT INTO community.open_loops AS loop(post_id,state,version,updated_at)
      VALUES (NEW.post_id,community.crossroads_loop_state(NEW.metadata->'followUp'),1,clock_timestamp())
    ON CONFLICT (post_id) DO UPDATE SET state=EXCLUDED.state,note=NULL,
      version=loop.version+1,updated_at=EXCLUDED.updated_at;
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER sync_crossroads_loop AFTER UPDATE OF metadata ON community.structured_posts
  FOR EACH ROW EXECUTE FUNCTION identity.sync_crossroads_loop();
CREATE FUNCTION identity.remove_post_loop() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  DELETE FROM community.open_loops WHERE post_id=NEW.id;
  DELETE FROM identity.discussion_follows WHERE post_id=NEW.id;
  RETURN NEW;
END; $$;
CREATE TRIGGER remove_post_loop AFTER UPDATE OF deleted_at,purged_at ON community.posts
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL OR NEW.purged_at IS NOT NULL)
  EXECUTE FUNCTION identity.remove_post_loop();

CREATE FUNCTION community.read_loop(p_post uuid)
RETURNS TABLE(state varchar,note varchar,version integer,updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT l.state,l.note,l.version,l.updated_at FROM community.open_loops l
  WHERE l.post_id=p_post AND community.public_item_visible(p_post)
$$;
CREATE FUNCTION community.review_loop(p_session uuid,p_post uuid)
RETURNS TABLE(state varchar,note varchar,version integer,updated_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM 1 FROM identity.community_actor(p_session,true);
  RETURN QUERY SELECT l.state,l.note,l.version,l.updated_at FROM community.open_loops l
    JOIN community.posts p ON p.id=l.post_id
    WHERE l.post_id=p_post AND p.deleted_at IS NULL AND p.purged_at IS NULL;
END; $$;

CREATE FUNCTION community.update_loop(p_session uuid,p_post uuid,p_state text,p_note text,p_version integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; root community.posts%ROWTYPE; existing community.open_loops%ROWTYPE;
BEGIN
  IF p_state IS NULL OR p_state NOT IN ('pending','updated','resolved') OR p_version IS NULL OR
     p_version NOT BETWEEN 0 AND 2147483646 OR
     (p_note IS NOT NULL AND (p_state='pending' OR NOT community.interview_text_valid(p_note,1,1000))) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid follow-up';
  END IF;
  SELECT a.account_id,a.profile_id INTO actor FROM identity.community_actor(p_session,false) a;
  SELECT p.* INTO root FROM community.posts p WHERE p.id=p_post FOR UPDATE;
  IF root.id IS NULL OR root.is_reply OR root.profile_id<>actor.profile_id OR NOT community.public_item_visible(p_post) THEN
    RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Discussion unavailable';
  END IF;
  PERFORM 1 FROM community.rooms r WHERE r.id=root.room_id AND r.is_open FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Room unavailable'; END IF;

  SELECT * INTO existing FROM community.open_loops l WHERE l.post_id=p_post;
  IF existing.version IS NOT NULL AND existing.state=p_state AND existing.note IS NOT DISTINCT FROM p_note THEN
    RETURN existing.version;
  END IF;
  IF coalesce(existing.version,0)<>p_version OR
     EXISTS (SELECT 1 FROM identity.post_reports r WHERE r.post_id=p_post AND r.status='pending') OR
     (EXISTS (SELECT 1 FROM community.structured_posts s WHERE s.post_id=p_post AND s.kind='crossroads')
       AND (p_state<>'pending' OR existing.version IS NOT NULL)) THEN
    RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Follow-up is under review or has changed';
  END IF;
  PERFORM identity.interaction_quota(actor.account_id);
  INSERT INTO community.open_loops(post_id,state,note,version,updated_at)
    VALUES (p_post,p_state,p_note,p_version+1,clock_timestamp())
  ON CONFLICT (post_id) DO UPDATE
    SET state=EXCLUDED.state,note=EXCLUDED.note,version=EXCLUDED.version,updated_at=EXCLUDED.updated_at;
  UPDATE community.posts SET moderation_version=moderation_version+1 WHERE id=p_post;
  RETURN p_version+1;
END; $$;

CREATE FUNCTION community.discussion_following(p_session uuid,p_post uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
  SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
  RETURN EXISTS (SELECT 1 FROM identity.discussion_follows f
    WHERE f.account_id=actor AND f.post_id=p_post AND community.public_item_visible(p_post));
END; $$;
CREATE FUNCTION community.set_discussion_follow(p_session uuid,p_post uuid,p_desired boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; revision integer; present boolean;
BEGIN
  SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
  IF p_desired IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Choose follow or unfollow'; END IF;
  SELECT EXISTS(SELECT 1 FROM identity.discussion_follows f WHERE f.account_id=actor AND f.post_id=p_post) INTO present;
  IF NOT p_desired THEN
    IF present THEN
      PERFORM identity.interaction_quota(actor);
      DELETE FROM identity.discussion_follows WHERE account_id=actor AND post_id=p_post;
    END IF;
    RETURN false;
  END IF;
  PERFORM 1 FROM community.posts p JOIN community.rooms r ON r.id=p.room_id
    WHERE p.id=p_post AND NOT p.is_reply AND community.public_item_visible(p_post) FOR SHARE OF p,r;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Discussion unavailable'; END IF;
  IF present THEN RETURN true; END IF;
  IF (SELECT count(*) FROM identity.discussion_follows f WHERE f.account_id=actor)>=200 THEN
    RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Discussion follow limit reached';
  END IF;
  SELECT l.version INTO revision FROM community.open_loops l WHERE l.post_id=p_post;
  PERFORM identity.interaction_quota(actor);
  INSERT INTO identity.discussion_follows VALUES(actor,p_post,coalesce(revision,0),coalesce(revision,0));
  RETURN true;
END; $$;

CREATE FUNCTION community.discussion_inbox(p_session uuid)
RETURNS TABLE(post_id uuid,title varchar,state varchar,version integer,updated_at timestamptz,unread boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record;
BEGIN
  SELECT a.account_id,a.profile_id INTO actor FROM identity.community_actor(p_session,false) a;
  RETURN QUERY SELECT p.id,p.title,l.state,l.version,l.updated_at,l.version>f.seen_version
    FROM identity.discussion_follows f JOIN community.open_loops l ON l.post_id=f.post_id
    JOIN community.posts p ON p.id=f.post_id
    WHERE f.account_id=actor.account_id AND l.version>f.start_version AND l.state<>'pending'
      AND p.profile_id<>actor.profile_id AND community.public_item_visible(p.id)
    ORDER BY l.updated_at DESC,p.id DESC LIMIT 30;
END; $$;
CREATE FUNCTION community.read_discussion_notice(p_session uuid,p_post uuid,p_version integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
  SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
  UPDATE identity.discussion_follows f SET seen_version=p_version
    FROM community.open_loops l WHERE f.account_id=actor AND f.post_id=p_post AND l.post_id=f.post_id
      AND l.version=p_version AND l.state<>'pending' AND p_version>f.seen_version
      AND community.public_item_visible(p_post);
END; $$;

-- Bounded, chronological candidates. Reply signals count distinct other participants, up to three.
CREATE FUNCTION community.rank_discussions(p_actor uuid,p_view text)
RETURNS TABLE(id uuid,state varchar,updated_at timestamptz)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
BEGIN
  IF p_view IS NULL OR p_view NOT IN ('ranked','pending','updates') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unknown discussion view';
  END IF;
  IF p_view<>'ranked' THEN
    RETURN QUERY SELECT l.post_id,l.state,l.updated_at FROM community.open_loops l
      WHERE (CASE p_view WHEN 'pending' THEN l.state='pending' ELSE l.state IN ('updated','resolved') END)
        AND community.public_item_visible(l.post_id)
      ORDER BY l.updated_at DESC,l.post_id DESC LIMIT 16;
    RETURN;
  END IF;
  RETURN QUERY
    WITH candidates AS MATERIALIZED (
      SELECT p.id,p.created_at,p.room_id,p.profile_id
        FROM community.posts p WHERE NOT p.is_reply AND p.created_at>=statement_timestamp()-interval '45 days'
          AND community.public_item_visible(p.id)
        ORDER BY p.created_at DESC,p.id DESC LIMIT 120
    ), signals AS (
      SELECT c.*, l.state,l.updated_at,
        coalesce(topic.field_id::text,c.room_id::text) AS topic_key,
        row_number() OVER(ORDER BY c.created_at DESC,c.id DESC) AS new_rank,
        120-2*floor(extract(epoch FROM (statement_timestamp()-c.created_at))/86400)
          + least(3,coalesce(replies.total,0))*4
          + CASE WHEN p_actor IS NOT NULL AND EXISTS (
              SELECT 1 FROM identity.field_follows f WHERE f.account_id=p_actor
              AND (f.field_id=topic.field_id OR EXISTS (
                SELECT 1 FROM community.room_fields rf JOIN community.fields active ON active.id=rf.field_id
                WHERE rf.room_id=c.room_id AND rf.field_id=f.field_id AND active.status='active'))
            ) THEN 20 ELSE 0 END
          + CASE WHEN p_actor IS NOT NULL AND EXISTS (
              SELECT 1 FROM identity.discussion_follows f WHERE f.account_id=p_actor AND f.post_id=c.id
            ) THEN 4 ELSE 0 END AS score
      FROM candidates c LEFT JOIN community.open_loops l ON l.post_id=c.id
      LEFT JOIN LATERAL (
        SELECT f.id AS field_id FROM community.fields f
        WHERE f.status='active' AND (EXISTS(SELECT 1 FROM community.structured_posts s WHERE s.post_id=c.id AND s.field_id=f.id)
          OR EXISTS(SELECT 1 FROM community.room_fields rf WHERE rf.room_id=c.room_id AND rf.field_id=f.id))
        ORDER BY EXISTS(SELECT 1 FROM community.structured_posts s WHERE s.post_id=c.id AND s.field_id=f.id) DESC,f.display_order,f.id LIMIT 1
      ) topic ON true
      LEFT JOIN LATERAL (
        SELECT count(DISTINCT r.profile_id) AS total FROM (
          SELECT q.profile_id FROM community.posts q
          WHERE q.root_post_id=c.id AND q.is_reply AND q.profile_id<>c.profile_id AND community.public_item_visible(q.id)
          ORDER BY q.created_at DESC,q.id DESC LIMIT 12
        ) r
      ) replies ON true
    ), balanced AS (
      SELECT s.*,row_number() OVER(PARTITION BY s.topic_key ORDER BY s.score DESC,s.created_at DESC,s.id DESC) AS topic_rank
      FROM signals s
    )
    SELECT b.id,b.state,b.updated_at FROM balanced b
    ORDER BY CASE WHEN b.new_rank<=3 THEN 0 WHEN b.topic_rank<=2 THEN 1 ELSE 2 END,
      CASE WHEN b.new_rank<=3 THEN b.new_rank END,b.score DESC,b.created_at DESC,b.id DESC LIMIT 16;
END; $$;

CREATE FUNCTION community.public_discussion_discovery(p_view text)
RETURNS TABLE(id uuid,state varchar,updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT * FROM community.rank_discussions(NULL,p_view)
$$;
CREATE FUNCTION community.member_discussion_discovery(p_session uuid)
RETURNS TABLE(id uuid,state varchar,updated_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
  SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
  RETURN QUERY SELECT * FROM community.rank_discussions(actor,'ranked');
END; $$;

REVOKE ALL ON community.open_loops,identity.discussion_follows FROM PUBLIC;
REVOKE ALL ON FUNCTION community.crossroads_loop_state(jsonb),identity.sync_crossroads_loop(),identity.remove_post_loop(),
  community.read_loop(uuid),community.review_loop(uuid,uuid),community.update_loop(uuid,uuid,text,text,integer),
  community.discussion_following(uuid,uuid),community.set_discussion_follow(uuid,uuid,boolean),
  community.discussion_inbox(uuid),community.read_discussion_notice(uuid,uuid,integer),
  community.rank_discussions(uuid,text),community.public_discussion_discovery(text),community.member_discussion_discovery(uuid) FROM PUBLIC;
COMMIT;

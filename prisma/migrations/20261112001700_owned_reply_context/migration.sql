BEGIN;
DROP FUNCTION community.own_posts(uuid,timestamptz,uuid,integer);
-- Authors must be able to remove their own hidden posts without exposing them publicly.
CREATE FUNCTION community.own_posts(p_session_id uuid,p_before timestamptz,p_before_id uuid,p_limit integer)
RETURNS TABLE(id uuid,title text,body text,created_at timestamptz,room_name text,hidden_at timestamptz,purged_at timestamptz,is_reply boolean,root_post_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE author uuid;
BEGIN
  SELECT a.profile_id INTO author FROM identity.community_actor(p_session_id,false) a;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 51 OR ((p_before IS NULL)<>(p_before_id IS NULL)) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid author query'; END IF;
  RETURN QUERY SELECT p.id,p.title::text,p.body::text,p.created_at,r.name::text,p.hidden_at,p.purged_at,p.is_reply,p.root_post_id
    FROM community.posts p JOIN community.rooms r ON r.id=p.room_id
    WHERE p.profile_id=author AND p.deleted_at IS NULL AND (p_before IS NULL OR (p.created_at,p.id)<(p_before,p_before_id))
    ORDER BY p.created_at DESC,p.id DESC LIMIT p_limit;
END;
$$;
REVOKE ALL ON FUNCTION community.own_posts(uuid,timestamptz,uuid,integer) FROM PUBLIC;
COMMIT;

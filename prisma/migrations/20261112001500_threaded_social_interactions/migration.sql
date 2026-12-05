BEGIN;
-- Replies share the established moderation, reports, author deletion and audit target.
ALTER TABLE community.posts ADD COLUMN is_reply boolean NOT NULL DEFAULT false,
 ADD COLUMN root_post_id uuid REFERENCES community.posts(id) ON DELETE SET NULL ON UPDATE CASCADE,
 ADD COLUMN parent_id uuid REFERENCES community.posts(id) ON DELETE SET NULL ON UPDATE CASCADE,
 ADD COLUMN depth integer NOT NULL DEFAULT 0,
 ADD COLUMN thread_removed_at timestamptz(3);
ALTER TABLE community.posts ADD CONSTRAINT posts_thread_shape CHECK (
 (NOT is_reply AND root_post_id IS NULL AND parent_id IS NULL AND depth=0 AND thread_removed_at IS NULL) OR
 (is_reply AND depth BETWEEN 1 AND 3 AND (root_post_id IS NOT NULL OR thread_removed_at IS NOT NULL) AND length(body)<=2000));
CREATE INDEX posts_root_created_id_idx ON community.posts(root_post_id,created_at,id) WHERE is_reply;
CREATE INDEX posts_parent_id_idx ON community.posts(parent_id);
CREATE INDEX posts_removed_thread_idx ON community.posts(thread_removed_at,id) WHERE is_reply;
CREATE INDEX posts_root_feed_idx ON community.posts(created_at DESC,id DESC) WHERE NOT is_reply;
CREATE INDEX posts_room_root_feed_idx ON community.posts(room_id,created_at DESC,id DESC) WHERE NOT is_reply;
CREATE TABLE identity.item_likes (
 account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE ON UPDATE CASCADE,
 post_id uuid NOT NULL REFERENCES community.posts(id) ON DELETE CASCADE ON UPDATE CASCADE,
 created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(account_id,post_id));
CREATE INDEX item_likes_post_id_idx ON identity.item_likes(post_id);
CREATE TABLE identity.saved_posts (
 account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE ON UPDATE CASCADE,
 post_id uuid NOT NULL REFERENCES community.posts(id) ON DELETE CASCADE ON UPDATE CASCADE,
 created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(account_id,post_id));
CREATE INDEX saved_posts_account_created_id_idx ON identity.saved_posts(account_id,created_at DESC,post_id DESC);
CREATE INDEX saved_posts_post_id_idx ON identity.saved_posts(post_id);
CREATE TABLE identity.interaction_limits (
 account_id uuid PRIMARY KEY REFERENCES identity.accounts(id) ON DELETE CASCADE ON UPDATE CASCADE,
 window_started_at timestamptz(3) NOT NULL, count integer NOT NULL CHECK(count BETWEEN 1 AND 30));
CREATE INDEX interaction_limits_window_idx ON identity.interaction_limits(window_started_at,account_id);
REVOKE ALL ON identity.item_likes,identity.saved_posts,identity.interaction_limits FROM PUBLIC;

CREATE FUNCTION community.public_item_visible(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM community.posts p JOIN community.rooms r ON r.id=p.room_id
 WHERE p.id=p_id AND p.hidden_at IS NULL AND p.deleted_at IS NULL AND p.purged_at IS NULL AND r.is_open
 AND (NOT p.is_reply OR EXISTS(SELECT 1 FROM community.posts root WHERE root.id=p.root_post_id AND NOT root.is_reply
 AND root.hidden_at IS NULL AND root.deleted_at IS NULL AND root.purged_at IS NULL)));
$$;
DROP POLICY public_visible_posts ON community.posts;
CREATE POLICY public_visible_posts ON community.posts FOR SELECT USING(community.public_item_visible(id));

CREATE FUNCTION identity.guard_reply_shape() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE root community.posts%ROWTYPE; parent community.posts%ROWTYPE;
BEGIN
 IF NEW.is_reply AND NEW.root_post_id IS NOT NULL THEN
  SELECT * INTO root FROM community.posts WHERE id=NEW.root_post_id;
  IF NOT FOUND OR root.is_reply OR root.room_id<>NEW.room_id THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Invalid thread'; END IF;
  IF NEW.parent_id IS NULL THEN
   -- FK detachment preserves historical depth; initial replies must start at depth one.
   IF TG_OP='INSERT' AND NEW.depth<>1 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Invalid reply depth'; END IF;
  ELSE
   SELECT * INTO parent FROM community.posts WHERE id=NEW.parent_id;
   IF NOT FOUND OR NOT parent.is_reply OR parent.root_post_id<>NEW.root_post_id OR NEW.depth<>parent.depth+1 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Invalid reply parent'; END IF;
  END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER reply_shape BEFORE INSERT OR UPDATE OF root_post_id,parent_id,depth,room_id,is_reply ON community.posts FOR EACH ROW EXECUTE FUNCTION identity.guard_reply_shape();
CREATE FUNCTION identity.detach_thread() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT OLD.is_reply THEN UPDATE community.posts SET root_post_id=NULL,thread_removed_at=clock_timestamp() WHERE root_post_id=OLD.id; END IF;
 RETURN OLD;
END;
$$;
CREATE TRIGGER detach_thread BEFORE DELETE ON community.posts FOR EACH ROW EXECUTE FUNCTION identity.detach_thread();

-- Internal only. Account, root, Room and item locks serialize revocation/removal with writes.
CREATE FUNCTION identity.social_actor(p_session uuid,p_item uuid,p_root_only boolean)
RETURNS TABLE(account_id uuid,profile_id uuid) LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE actor record; target community.posts%ROWTYPE; root_id uuid;
BEGIN
 SELECT * INTO actor FROM identity.community_actor(p_session,false);
 SELECT CASE WHEN p.is_reply THEN p.root_post_id ELSE p.id END INTO root_id FROM community.posts p WHERE p.id=p_item;
 PERFORM 1 FROM community.posts p JOIN community.rooms r ON r.id=p.room_id WHERE p.id=root_id FOR UPDATE OF p FOR SHARE OF r;
 SELECT * INTO target FROM community.posts WHERE id=p_item FOR UPDATE;
 IF target.id IS NULL OR NOT community.public_item_visible(p_item) OR (p_root_only AND target.is_reply) THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Content unavailable'; END IF;
 IF NOT EXISTS(SELECT 1 FROM identity.auth_sessions WHERE id=p_session AND expires_at>clock_timestamp()) THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Session expired'; END IF;
 RETURN QUERY SELECT actor.account_id,actor.profile_id;
END;
$$;
CREATE FUNCTION identity.interaction_quota(p_actor uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE quota identity.interaction_limits%ROWTYPE; instant timestamptz:=clock_timestamp();
BEGIN
 SELECT * INTO quota FROM identity.interaction_limits WHERE account_id=p_actor;
 IF FOUND AND quota.window_started_at>instant-interval '60 seconds' THEN
  IF quota.count>=30 THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Interaction limit reached'; END IF;
  UPDATE identity.interaction_limits SET count=count+1 WHERE account_id=p_actor;
 ELSE INSERT INTO identity.interaction_limits VALUES(p_actor,instant,1) ON CONFLICT(account_id) DO UPDATE SET window_started_at=EXCLUDED.window_started_at,count=1; END IF;
END;
$$;
CREATE FUNCTION community.publish_reply(p_session uuid,p_root uuid,p_parent uuid,p_body text,p_request uuid)
RETURNS TABLE(id uuid,created boolean) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; parent community.posts%ROWTYPE; root community.posts%ROWTYPE; receipt identity.post_submissions%ROWTYPE;
 instant timestamptz; digest text; published uuid; nesting integer:=1; quota identity.posting_limits%ROWTYPE;
 whitespace text:=E' \t\n\r\f\013'||U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
 p_body:=btrim(p_body,whitespace);
 IF p_body IS NULL OR length(p_body) NOT BETWEEN 1 AND 2000 OR p_request IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid reply'; END IF;
 SELECT * INTO actor FROM identity.social_actor(p_session,p_root,true);
 SELECT * INTO root FROM community.posts WHERE community.posts.id=p_root;
 digest:=encode(sha256(convert_to(jsonb_build_array('reply',p_root,p_parent,p_body)::text,'UTF8')),'hex'); instant:=clock_timestamp();
 DELETE FROM identity.post_submissions ps WHERE ps.account_id=actor.account_id AND ps.expires_at<=instant;
 SELECT * INTO receipt FROM identity.post_submissions ps WHERE ps.account_id=actor.account_id AND ps.request_id=p_request;
 IF FOUND THEN
  IF receipt.payload_hash<>digest THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Retry payload changed'; END IF;
  IF receipt.post_id IS NULL OR NOT community.public_item_visible(receipt.post_id) THEN RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Reply unavailable'; END IF;
  RETURN QUERY SELECT receipt.post_id,false; RETURN;
 END IF;
 IF p_parent IS NOT NULL THEN
  SELECT * INTO parent FROM community.posts p WHERE p.id=p_parent FOR SHARE;
  IF NOT FOUND OR NOT parent.is_reply OR parent.root_post_id<>p_root OR NOT community.public_item_visible(p_parent) THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Parent unavailable'; END IF;
  nesting:=parent.depth+1;
 END IF;
 IF nesting>3 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Maximum reply depth is three'; END IF;
 IF NOT EXISTS(SELECT 1 FROM identity.auth_sessions WHERE identity.auth_sessions.id=p_session AND expires_at>clock_timestamp()) THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Session expired'; END IF;
 SELECT * INTO quota FROM identity.posting_limits WHERE account_id=actor.account_id;
 IF FOUND AND quota.window_started_at>instant-interval '60 seconds' THEN
  IF quota.count>=5 THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Posting limit reached'; END IF;
  UPDATE identity.posting_limits SET count=count+1 WHERE account_id=actor.account_id;
 ELSE INSERT INTO identity.posting_limits VALUES(actor.account_id,instant,1) ON CONFLICT(account_id) DO UPDATE SET window_started_at=EXCLUDED.window_started_at,count=1; END IF;
 INSERT INTO community.posts(profile_id,room_id,title,body,is_reply,root_post_id,parent_id,depth)
 VALUES(actor.profile_id,root.room_id,'Reply',p_body,true,p_root,p_parent,nesting) RETURNING community.posts.id INTO published;
 INSERT INTO identity.post_submissions VALUES(actor.account_id,p_request,published,digest,instant,instant+interval '24 hours');
 RETURN QUERY SELECT published,true;
END;
$$;
CREATE FUNCTION community.set_like(p_session uuid,p_item uuid,p_desired boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; existing boolean;
BEGIN
 IF p_desired IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Desired state required'; END IF;
 SELECT * INTO actor FROM identity.social_actor(p_session,p_item,false);
 SELECT EXISTS(SELECT 1 FROM identity.item_likes WHERE account_id=actor.account_id AND post_id=p_item) INTO existing;
 IF existing<>p_desired THEN
  PERFORM identity.interaction_quota(actor.account_id);
  IF p_desired THEN INSERT INTO identity.item_likes(account_id,post_id) VALUES(actor.account_id,p_item) ON CONFLICT DO NOTHING;
  ELSE DELETE FROM identity.item_likes WHERE account_id=actor.account_id AND post_id=p_item; END IF;
 END IF;
 RETURN jsonb_build_object('liked',p_desired,'likeCount',(SELECT count(*) FROM identity.item_likes WHERE post_id=p_item));
END;
$$;
CREATE FUNCTION community.set_saved(p_session uuid,p_item uuid,p_desired boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; existing boolean;
BEGIN
 IF p_desired IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Desired state required'; END IF;
 IF p_desired THEN SELECT * INTO actor FROM identity.social_actor(p_session,p_item,true);
 ELSE SELECT * INTO actor FROM identity.community_actor(p_session,false); END IF;
 SELECT EXISTS(SELECT 1 FROM identity.saved_posts WHERE account_id=actor.account_id AND post_id=p_item) INTO existing;
 IF existing<>p_desired THEN
  PERFORM identity.interaction_quota(actor.account_id);
  IF p_desired THEN INSERT INTO identity.saved_posts(account_id,post_id) VALUES(actor.account_id,p_item) ON CONFLICT DO NOTHING;
  ELSE DELETE FROM identity.saved_posts WHERE account_id=actor.account_id AND post_id=p_item; END IF;
 END IF;
 RETURN jsonb_build_object('saved',p_desired);
END;
$$;
CREATE FUNCTION community.item_totals(p_ids uuid[]) RETURNS TABLE(id uuid,like_count bigint,reply_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF p_ids IS NULL OR cardinality(p_ids)>100 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid item batch'; END IF;
 RETURN QUERY SELECT p.id,(SELECT count(*) FROM identity.item_likes l WHERE l.post_id=p.id),
 (SELECT count(*) FROM community.posts q WHERE q.is_reply AND (CASE WHEN p.is_reply THEN q.parent_id=p.id ELSE q.root_post_id=p.id END) AND community.public_item_visible(q.id))
 FROM community.posts p WHERE p.id=ANY(p_ids) AND community.public_item_visible(p.id);
END;
$$;
CREATE FUNCTION community.viewer_interactions(p_session uuid,p_ids uuid[]) RETURNS TABLE(id uuid,liked boolean,saved boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 IF p_ids IS NULL OR cardinality(p_ids)>100 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid item batch'; END IF;
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 RETURN QUERY SELECT p.id,EXISTS(SELECT 1 FROM identity.item_likes l WHERE l.account_id=actor AND l.post_id=p.id),
 EXISTS(SELECT 1 FROM identity.saved_posts s WHERE s.account_id=actor AND s.post_id=p.id)
 FROM community.posts p WHERE p.id=ANY(p_ids) AND community.public_item_visible(p.id);
END;
$$;
CREATE FUNCTION community.reply_page(p_root uuid,p_after timestamptz,p_after_id uuid,p_limit integer)
RETURNS TABLE(id uuid,body text,created_at timestamptz,author_id uuid,username text,parent_id uuid,depth integer,unavailable boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 51 OR (p_after IS NULL)<>(p_after_id IS NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid reply query'; END IF;
 IF NOT EXISTS(SELECT 1 FROM community.posts p WHERE p.id=p_root AND NOT p.is_reply AND community.public_item_visible(p.id)) THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Thread unavailable'; END IF;
 RETURN QUERY SELECT p.id,CASE WHEN community.public_item_visible(p.id) THEN p.body ELSE '[reply unavailable]' END::text,p.created_at,
 CASE WHEN community.public_item_visible(p.id) THEN pr.id END,CASE WHEN community.public_item_visible(p.id) THEN pr.username::text END,
 p.parent_id,p.depth,NOT community.public_item_visible(p.id)
 FROM community.posts p JOIN community.profiles pr ON pr.id=p.profile_id
 WHERE p.is_reply AND p.root_post_id=p_root AND (p_after IS NULL OR (p.created_at,p.id)>(p_after,p_after_id)) ORDER BY p.created_at,p.id LIMIT p_limit;
END;
$$;
CREATE FUNCTION community.saved_page(p_session uuid,p_before timestamptz,p_before_id uuid,p_limit integer)
RETURNS TABLE(id uuid,created_at timestamptz,post jsonb) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 51 OR (p_before IS NULL)<>(p_before_id IS NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid saved query'; END IF;
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 RETURN QUERY SELECT s.post_id,s.created_at,CASE WHEN community.public_item_visible(p.id) THEN
 jsonb_build_object('id',p.id,'title',p.title,'body',p.body,'createdAt',p.created_at,'updatedAt',p.updated_at,
 'author',jsonb_build_object('id',pr.id,'username',pr.username),'room',jsonb_build_object('id',r.id,'slug',r.slug,'name',r.name,'description',r.description)) END
 FROM identity.saved_posts s JOIN community.posts p ON p.id=s.post_id JOIN community.profiles pr ON pr.id=p.profile_id JOIN community.rooms r ON r.id=p.room_id
 WHERE s.account_id=actor AND (p_before IS NULL OR(s.created_at,s.post_id)<(p_before,p_before_id)) ORDER BY s.created_at DESC,s.post_id DESC LIMIT p_limit;
END;
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA community,identity FROM PUBLIC;
COMMIT;

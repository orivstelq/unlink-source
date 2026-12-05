BEGIN;
-- RLS security barriers prevent non-leakproof text predicates using GIN first.
-- This narrow reader enforces the canonical visibility predicate after indexed matching.
CREATE FUNCTION community.search_posts(p_query text,p_before timestamptz,p_before_id uuid,p_limit integer)
RETURNS TABLE(id uuid,created_at timestamptz,title text,summary text,slug text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE terms tsquery;
BEGIN
 IF p_query IS NULL OR length(p_query) NOT BETWEEN 1 AND 512 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 51 OR (p_before IS NULL)<>(p_before_id IS NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid public search'; END IF;
 terms:=to_tsquery('simple'::regconfig,p_query);
 IF numnode(terms)>32 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Search too broad'; END IF;
 RETURN QUERY SELECT p.id,p.created_at,p.title::text,left(p.body,240),p.id::text FROM community.posts p JOIN community.rooms r ON r.id=p.room_id
 WHERE NOT p.is_reply AND p.hidden_at IS NULL AND p.deleted_at IS NULL AND p.purged_at IS NULL AND r.is_open
 AND to_tsvector('simple'::regconfig,p.title||' '||p.body) @@ terms AND community.public_item_visible(p.id)
 AND(p_before IS NULL OR(p.created_at,p.id)<(p_before,p_before_id)) ORDER BY p.created_at DESC,p.id DESC LIMIT p_limit;
END;
$$;
CREATE OR REPLACE FUNCTION community.item_totals(p_ids uuid[]) RETURNS TABLE(id uuid,like_count bigint,reply_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF p_ids IS NULL OR cardinality(p_ids)>100 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid item batch'; END IF;
 RETURN QUERY SELECT p.id,(SELECT count(*) FROM identity.item_likes l WHERE l.post_id=p.id),
 CASE WHEN p.is_reply THEN(SELECT count(*) FROM community.posts q WHERE q.is_reply AND q.parent_id=p.id AND community.public_item_visible(q.id))
 ELSE(SELECT count(*) FROM community.posts q WHERE q.is_reply AND q.root_post_id=p.id AND community.public_item_visible(q.id))END
 FROM community.posts p WHERE p.id=ANY(p_ids) AND community.public_item_visible(p.id);
END;
$$;
REVOKE ALL ON FUNCTION community.search_posts(text,timestamptz,uuid,integer) FROM PUBLIC;
COMMIT;

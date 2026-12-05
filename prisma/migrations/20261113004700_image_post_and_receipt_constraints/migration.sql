BEGIN;
ALTER TABLE community.posts DROP CONSTRAINT posts_visible_text;
ALTER TABLE community.posts ADD CONSTRAINT posts_visible_text CHECK (
 btrim(title,E' \t\n\r\f\013'||U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')<>'' AND
 (btrim(body,E' \t\n\r\f\013'||U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')<>'' OR (has_images AND NOT is_reply))
);
ALTER FUNCTION community.begin_image(uuid,uuid,text) RENAME TO begin_image_before_expiry;
CREATE FUNCTION community.begin_image(p_session uuid,p_request uuid,p_hash text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 UPDATE identity.media_uploads SET request_id=NULL,input_hash=NULL WHERE account_id=actor AND request_id=p_request AND created_at<=clock_timestamp()-interval '24 hours';
 RETURN community.begin_image_before_expiry(p_session,p_request,p_hash);
END;$$;
ALTER FUNCTION identity.image_cleanup(integer,boolean,uuid) RENAME TO image_cleanup_before_expiry;
CREATE FUNCTION identity.image_cleanup(p_limit integer,p_dry boolean,p_ack uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;n integer;
BEGIN
 -- The original function validates bounded options and does no writes in preview.
 result:=identity.image_cleanup_before_expiry(p_limit,p_dry,p_ack);
 IF p_ack IS NULL THEN
  IF p_dry THEN SELECT count(*)::integer INTO n FROM (SELECT id FROM identity.media_uploads WHERE request_id IS NOT NULL AND created_at<=clock_timestamp()-interval '24 hours' LIMIT p_limit)x;
  ELSE UPDATE identity.media_uploads SET request_id=NULL,input_hash=NULL WHERE id IN(SELECT id FROM identity.media_uploads WHERE request_id IS NOT NULL AND created_at<=clock_timestamp()-interval '24 hours' ORDER BY created_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT;END IF;
  result:=result||jsonb_build_object('expiredReceipts',n);
 END IF;
 RETURN result;
END;$$;
CREATE INDEX media_receipts_expiry_idx ON identity.media_uploads(created_at,id) WHERE request_id IS NOT NULL;
REVOKE ALL ON FUNCTION community.begin_image(uuid,uuid,text),community.begin_image_before_expiry(uuid,uuid,text),identity.image_cleanup(integer,boolean,uuid),identity.image_cleanup_before_expiry(integer,boolean,uuid) FROM PUBLIC;
COMMIT;

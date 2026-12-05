BEGIN;
CREATE OR REPLACE FUNCTION identity.video_cleanup(p_limit integer,p_dry boolean,p_ack uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE items jsonb;n integer:=0;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 OR p_dry IS NULL OR (p_dry AND p_ack IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid cleanup';END IF;
 IF p_ack IS NOT NULL THEN
  UPDATE identity.video_objects SET deleted_at=clock_timestamp() WHERE object_key=p_ack AND delete_requested;
  DELETE FROM identity.media_uploads m WHERE m.id=(SELECT media_id FROM identity.video_objects WHERE object_key=p_ack) AND kind='video' AND state IN('rejected','deleted') AND (account_id IS NULL OR created_at<clock_timestamp()-interval '24 hours') AND NOT EXISTS(SELECT 1 FROM identity.video_objects o WHERE o.media_id=m.id AND o.deleted_at IS NULL);
  RETURN '{}';
 END IF;
 IF p_dry THEN
  SELECT count(*)::integer INTO n FROM(SELECT m.id FROM identity.media_uploads m WHERE m.kind='video' AND m.state IN('deleted','rejected') AND (m.account_id IS NULL OR m.created_at<clock_timestamp()-interval '24 hours') AND NOT EXISTS(SELECT 1 FROM identity.video_objects o WHERE o.media_id=m.id AND o.deleted_at IS NULL) LIMIT p_limit)x;
 ELSE
  DELETE FROM identity.media_uploads WHERE id IN(SELECT m.id FROM identity.media_uploads m WHERE m.kind='video' AND m.state IN('deleted','rejected') AND (m.account_id IS NULL OR m.created_at<clock_timestamp()-interval '24 hours') AND NOT EXISTS(SELECT 1 FROM identity.video_objects o WHERE o.media_id=m.id AND o.deleted_at IS NULL) ORDER BY m.created_at,m.id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT;
 END IF;
 IF NOT p_dry THEN UPDATE identity.media_uploads SET state='deleted',deleted_at=clock_timestamp(),alt_text='',post_id=NULL,position=NULL WHERE id IN(SELECT m.id FROM identity.media_uploads m JOIN identity.video_jobs j ON j.media_id=m.id WHERE m.kind='video' AND m.state IN('processing','ready') AND m.expires_at<=clock_timestamp() AND j.state<>'processing' ORDER BY m.expires_at,m.id LIMIT p_limit FOR UPDATE OF m SKIP LOCKED);END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('key',q.object_key,'variant',q.variant)),'[]'::jsonb) INTO items FROM(SELECT o.* FROM identity.video_objects o JOIN identity.media_uploads m ON m.id=o.media_id JOIN identity.video_jobs j ON j.media_id=m.id WHERE o.deleted_at IS NULL AND (o.delete_requested OR (p_dry AND m.state IN('processing','ready') AND m.expires_at<=clock_timestamp() AND j.state<>'processing')) ORDER BY o.created_at,o.object_key LIMIT p_limit)q;
 RETURN jsonb_build_object('items',items,'expiredRecords',n);
END;$$;
REVOKE ALL ON FUNCTION identity.video_cleanup(integer,boolean,uuid) FROM PUBLIC;
COMMIT;

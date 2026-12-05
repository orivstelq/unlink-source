BEGIN;
CREATE OR REPLACE FUNCTION identity.media_capacity(p_account uuid) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT sum(CASE WHEN state='processing' OR byte_size IS NULL THEN 5242880 ELSE byte_size END) FROM identity.media_uploads WHERE kind='image' AND (p_account IS NULL OR account_id=p_account) AND (state IN('processing','ready','attached') OR (p_account IS NULL AND bytes_deleted_at IS NULL))),0)
 +coalesce((SELECT sum(CASE WHEN j.state IN('uploaded','queued','processing') THEN 30408704 ELSE
 (SELECT coalesce(sum(coalesce(o.byte_size,CASE o.variant WHEN 'source' THEN 8388608 WHEN 'video' THEN 16777216 ELSE 5242880 END)),0) FROM identity.video_objects o WHERE o.media_id=m.id AND o.deleted_at IS NULL) END)
 FROM identity.media_uploads m JOIN identity.video_jobs j ON j.media_id=m.id WHERE p_account IS NULL OR m.account_id=p_account),0);
$$;
CREATE OR REPLACE FUNCTION identity.video_variant(p_id uuid,p_variant text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('key',o.object_key,'bytes',o.byte_size,'sha256',o.sha256,'transcript',j.transcript,'durationMs',j.duration_ms) FROM identity.video_objects o JOIN identity.video_jobs j ON j.media_id=o.media_id WHERE o.media_id=p_id AND j.state='ready' AND o.attempt=j.attempts AND o.variant=p_variant AND p_variant IN('video','poster') AND NOT o.delete_requested AND o.deleted_at IS NULL;
$$;

CREATE OR REPLACE FUNCTION community.begin_video(p_session uuid,p_request uuid,p_hash text,p_bytes integer,p_source_hash text,p_transcript text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;m identity.media_uploads%ROWTYPE;v jsonb;source uuid;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 IF p_request IS NULL OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR p_source_hash IS NULL OR p_source_hash !~ '^[a-f0-9]{64}$' OR p_bytes IS NULL OR p_bytes NOT BETWEEN 1 AND 8388608 OR p_transcript IS NULL OR length(p_transcript)>5000 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid video request';END IF;
 PERFORM pg_advisory_xact_lock(1936617316,1701737700);
 UPDATE identity.media_uploads SET request_id=NULL,input_hash=NULL WHERE account_id=actor AND request_id=p_request AND created_at<=clock_timestamp()-interval '24 hours';
 SELECT * INTO m FROM identity.media_uploads WHERE account_id=actor AND request_id=p_request FOR UPDATE;
 IF FOUND THEN
  IF m.kind<>'video' OR m.input_hash<>p_hash THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Retry changed';END IF;
  IF m.state IN('deleted','rejected') OR (m.state<>'attached' AND m.expires_at<=clock_timestamp()) THEN RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Video unavailable';END IF;
  RETURN jsonb_build_object('id',m.id,'created',false,'state',(SELECT state FROM identity.video_jobs WHERE media_id=m.id),'key',(SELECT object_key FROM identity.video_objects WHERE media_id=m.id AND variant='source'));
 END IF;
 IF identity.media_capacity(actor)+30408704>52428800 OR
  identity.media_capacity(NULL)+30408704>536870912 THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Video capacity reached';END IF;
 v:=community.begin_image_before_video(p_session,p_request,p_hash);
 UPDATE identity.media_uploads SET kind='video' WHERE id=(v->>'id')::uuid RETURNING * INTO m;
 INSERT INTO identity.video_jobs(media_id,transcript) VALUES(m.id,p_transcript);
 INSERT INTO identity.video_objects(media_id,variant,attempt,byte_size,sha256) VALUES(m.id,'source',0,p_bytes,p_source_hash) RETURNING object_key INTO source;
 RETURN jsonb_build_object('id',m.id,'created',true,'state','uploaded','key',source);
END;$$;
CREATE OR REPLACE FUNCTION community.begin_image(p_session uuid,p_request uuid,p_hash text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 IF EXISTS(SELECT 1 FROM identity.media_uploads WHERE account_id=actor AND request_id=p_request AND kind='video') THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Media kind changed';END IF;
 PERFORM pg_advisory_xact_lock(1936617316,1701737700);
 IF NOT EXISTS(SELECT 1 FROM identity.media_uploads WHERE account_id=actor AND request_id=p_request AND created_at>clock_timestamp()-interval '24 hours') AND (identity.media_capacity(actor)+5242880>52428800 OR identity.media_capacity(NULL)+5242880>536870912) THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Media capacity reached';END IF;
 RETURN community.begin_image_before_video(p_session,p_request,p_hash);
END;$$;
CREATE OR REPLACE FUNCTION community.publish_media_post(p_session uuid,p_room text,p_title text,p_body text,p_request uuid,p_company text,p_images jsonb) RETURNS TABLE(id uuid,created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;digest text;receipt identity.post_submissions%ROWTYPE; image jsonb; row identity.media_uploads%ROWTYPE; result uuid; image_id uuid;idx integer:=0;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 IF p_images IS NOT NULL AND (SELECT count(*) FROM jsonb_array_elements(p_images) WHERE value->>'kind'='video')>1 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='One video per post';END IF;
 IF p_request IS NULL OR p_body IS NULL OR length(p_body)>5000 OR jsonb_typeof(p_images) IS DISTINCT FROM 'array' OR jsonb_array_length(p_images) NOT BETWEEN 1 AND 4 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid images';END IF;
 digest:=encode(sha256(convert_to(jsonb_build_array('media-v1',p_room,p_title,p_body,p_company,p_images)::text,'UTF8')),'hex');
 SELECT * INTO receipt FROM identity.post_submissions WHERE account_id=actor AND request_id=p_request AND expires_at>clock_timestamp();
 IF FOUND THEN
  IF receipt.payload_hash<>digest THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Retry changed';END IF;
  IF receipt.post_id IS NULL OR NOT community.public_item_visible(receipt.post_id) THEN RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Post unavailable';END IF;
  RETURN QUERY SELECT receipt.post_id,false;RETURN;
 END IF;
 FOR image IN SELECT value FROM jsonb_array_elements(p_images) LOOP
  IF NOT identity.review_keys(image,CASE WHEN image->>'kind'='video' THEN ARRAY['id','alt','kind','transcript'] ELSE ARRAY['id','alt','kind'] END) OR jsonb_typeof(image->'id') IS DISTINCT FROM 'string' OR (image->>'id') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' OR jsonb_typeof(image->'alt') IS DISTINCT FROM 'string' OR length(btrim(image->>'alt')) NOT BETWEEN 1 AND 300 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid attachment';END IF;
  IF image->>'kind' NOT IN('image','video') OR (image->>'kind'='video' AND (jsonb_typeof(image->'transcript') IS DISTINCT FROM 'string' OR length(image->>'transcript')>5000)) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid media';END IF;
  image_id:=(image->>'id')::uuid;
  SELECT * INTO row FROM identity.media_uploads WHERE media_uploads.id=image_id AND account_id=actor AND state='ready' AND expires_at>clock_timestamp() FOR UPDATE;
  IF row.kind IS DISTINCT FROM image->>'kind' OR row.id IS NULL OR row.account_id IS DISTINCT FROM actor OR row.state<>'ready' OR row.expires_at<=clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Attachment unavailable';END IF;
  IF row.kind='video' AND EXISTS(SELECT 1 FROM identity.video_jobs WHERE media_id=row.id AND has_audio) AND length(btrim(image->>'transcript'))=0 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Audio requires a transcript';END IF;
 END LOOP;
 IF (SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(p_images))<>jsonb_array_length(p_images) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Duplicate image';END IF;
 -- Existing publisher owns Room/company gates, quota, identity and the canonical receipt.
 SELECT published.id INTO result FROM community.publish_post(p_session,p_room,p_title,CASE WHEN p_body='' THEN '[media attachment]' ELSE p_body END,p_request,p_company) published;
 UPDATE community.posts SET has_images=true,body=p_body WHERE posts.id=result;
 FOR image IN SELECT value FROM jsonb_array_elements(p_images) LOOP
  UPDATE identity.media_uploads SET state='attached',post_id=result,position=idx,alt_text=image->>'alt' WHERE media_uploads.id=(image->>'id')::uuid;IF image->>'kind'='video' THEN UPDATE identity.video_jobs SET transcript=image->>'transcript' WHERE media_id=(image->>'id')::uuid AND state='ready';IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Video not ready';END IF;END IF;idx:=idx+1;
 END LOOP;
 UPDATE identity.post_submissions SET payload_hash=digest WHERE account_id=actor AND request_id=p_request;
 RETURN QUERY SELECT result,true;
END;$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA community,identity FROM PUBLIC;
COMMIT;

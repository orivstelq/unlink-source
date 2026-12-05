BEGIN;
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
ALTER FUNCTION community.publish_image_post(uuid,text,text,text,uuid,text,jsonb) RENAME TO publish_image_before_video;
CREATE FUNCTION community.publish_image_post(p_session uuid,p_room text,p_title text,p_body text,p_request uuid,p_company text,p_images jsonb) RETURNS TABLE(id uuid,created boolean) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM 1 FROM identity.community_actor(p_session,false);
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_images) e JOIN identity.media_uploads m ON m.id=(e.value->>'id')::uuid WHERE m.kind<>'image') THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Image unavailable';END IF;
 RETURN QUERY SELECT * FROM community.publish_image_before_video(p_session,p_room,p_title,p_body,p_request,p_company,p_images);
END;$$;

CREATE FUNCTION identity.attachment_dto(p_id uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('id',m.id,'kind',m.kind,'width',m.width,'height',m.height,'alt',m.alt_text)||CASE WHEN m.kind='video' THEN jsonb_build_object('durationMs',j.duration_ms,'hasAudio',j.has_audio,'transcript',j.transcript) ELSE '{}'::jsonb END
 FROM identity.media_uploads m LEFT JOIN identity.video_jobs j ON j.media_id=m.id WHERE m.id=p_id;
$$;
CREATE FUNCTION community.post_attachments(p_posts uuid[]) RETURNS TABLE(post_id uuid,attachment jsonb,"position" integer) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF p_posts IS NULL OR cardinality(p_posts)>51 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid attachment batch';END IF;
 RETURN QUERY SELECT m.post_id,identity.attachment_dto(m.id),m.position FROM identity.media_uploads m WHERE m.post_id=ANY(p_posts) AND m.state='attached' AND community.public_item_visible(m.post_id) ORDER BY m.post_id,m.position;
END;$$;
CREATE FUNCTION community.review_attachments(p_session uuid,p_post uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM 1 FROM identity.community_actor(p_session,true);
 RETURN (SELECT coalesce(jsonb_agg(identity.attachment_dto(m.id) ORDER BY m.position),'[]'::jsonb) FROM identity.media_uploads m JOIN community.posts p ON p.id=m.post_id WHERE p.id=p_post AND m.state='attached' AND p.deleted_at IS NULL AND p.purged_at IS NULL);
END;$$;
CREATE FUNCTION identity.video_variant(p_id uuid,p_variant text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('key',o.object_key,'bytes',o.byte_size,'sha256',o.sha256) FROM identity.video_objects o JOIN identity.video_jobs j ON j.media_id=o.media_id WHERE o.media_id=p_id AND j.state='ready' AND o.attempt=j.attempts AND o.variant=p_variant AND p_variant IN('video','poster') AND NOT o.delete_requested AND o.deleted_at IS NULL;
$$;
CREATE FUNCTION community.public_video(p_id uuid,p_variant text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT identity.video_variant(m.id,p_variant) FROM identity.media_uploads m WHERE m.id=p_id AND m.kind='video' AND m.state='attached' AND community.public_item_visible(m.post_id);
$$;
CREATE FUNCTION community.own_video(p_session uuid,p_id uuid,p_variant text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 RETURN (SELECT identity.video_variant(m.id,p_variant) FROM identity.media_uploads m WHERE m.id=p_id AND m.account_id=actor AND m.kind='video' AND m.state='ready' AND m.expires_at>clock_timestamp());
END;$$;
CREATE FUNCTION community.review_video(p_session uuid,p_id uuid,p_variant text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM 1 FROM identity.community_actor(p_session,true);
 RETURN (SELECT identity.video_variant(m.id,p_variant) FROM identity.media_uploads m JOIN community.posts p ON p.id=m.post_id WHERE m.id=p_id AND m.kind='video' AND m.state='attached' AND p.deleted_at IS NULL AND p.purged_at IS NULL);
END;$$;
CREATE OR REPLACE FUNCTION community.public_image(p_id uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('key',m.object_key,'bytes',m.byte_size) FROM identity.media_uploads m WHERE m.id=p_id AND m.kind='image' AND m.state='attached' AND community.public_item_visible(m.post_id);
$$;
CREATE OR REPLACE FUNCTION community.post_images(p_posts uuid[]) RETURNS TABLE(post_id uuid,id uuid,width integer,height integer,alt text,"position" integer) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF p_posts IS NULL OR cardinality(p_posts)>51 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid image batch';END IF;
 RETURN QUERY SELECT m.post_id,m.id,m.width,m.height,m.alt_text::text,m.position FROM identity.media_uploads m WHERE m.post_id=ANY(p_posts) AND m.kind='image' AND m.state='attached' AND community.public_item_visible(m.post_id) ORDER BY m.post_id,m.position;
END;$$;
CREATE OR REPLACE FUNCTION community.own_image(p_session uuid,p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 RETURN (SELECT jsonb_build_object('key',m.object_key,'bytes',m.byte_size) FROM identity.media_uploads m WHERE m.id=p_id AND m.kind='image' AND m.account_id=actor AND m.state='ready' AND m.expires_at>clock_timestamp());
END;$$;
CREATE OR REPLACE FUNCTION community.review_image(p_session uuid,p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM 1 FROM identity.community_actor(p_session,true);
 RETURN (SELECT jsonb_build_object('key',m.object_key,'bytes',m.byte_size) FROM identity.media_uploads m JOIN community.posts p ON p.id=m.post_id WHERE m.id=p_id AND m.kind='image' AND m.state='attached' AND p.deleted_at IS NULL AND p.purged_at IS NULL);
END;$$;
CREATE OR REPLACE FUNCTION community.review_images(p_session uuid,p_post uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM 1 FROM identity.community_actor(p_session,true);
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.id,'width',m.width,'height',m.height,'alt',m.alt_text) ORDER BY m.position),'[]'::jsonb) FROM identity.media_uploads m JOIN community.posts p ON p.id=m.post_id WHERE p.id=p_post AND m.kind='image' AND m.state='attached' AND p.deleted_at IS NULL AND p.purged_at IS NULL);
END;$$;

-- Do not let the legacy image eraser acknowledge or forget video object inventories.
CREATE OR REPLACE FUNCTION identity.image_cleanup(p_limit integer,p_dry boolean,p_ack uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE items jsonb;n integer:=0;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 OR p_dry IS NULL OR (p_ack IS NOT NULL AND p_dry) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid cleanup';END IF;
 IF p_ack IS NOT NULL THEN
  UPDATE identity.media_uploads SET bytes_deleted_at=clock_timestamp() WHERE id=p_ack AND kind='image' AND state IN('deleted','rejected');
  DELETE FROM identity.media_uploads WHERE id=p_ack AND kind='image' AND bytes_deleted_at IS NOT NULL AND (account_id IS NULL OR created_at<=clock_timestamp()-interval '24 hours');
  RETURN '{}';
 END IF;
 IF NOT p_dry THEN UPDATE identity.media_uploads SET state='deleted',deleted_at=clock_timestamp(),post_id=NULL,alt_text='',position=NULL WHERE id IN(SELECT id FROM identity.media_uploads WHERE kind='image' AND state IN('processing','ready') AND expires_at<=clock_timestamp() ORDER BY expires_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',q.id,'key',q.object_key)),'[]'::jsonb) INTO items FROM(SELECT id,object_key FROM identity.media_uploads WHERE kind='image' AND ((state IN('deleted','rejected') AND (bytes_deleted_at IS NULL OR account_id IS NULL OR created_at<=clock_timestamp()-interval '24 hours')) OR (p_dry AND state IN('processing','ready') AND expires_at<=clock_timestamp())) ORDER BY created_at,id LIMIT p_limit)q;
 IF p_dry THEN SELECT count(*)::integer INTO n FROM(SELECT id FROM identity.media_uploads WHERE request_id IS NOT NULL AND created_at<=clock_timestamp()-interval '24 hours' LIMIT p_limit)x;
 ELSE UPDATE identity.media_uploads SET request_id=NULL,input_hash=NULL WHERE id IN(SELECT id FROM identity.media_uploads WHERE request_id IS NOT NULL AND created_at<=clock_timestamp()-interval '24 hours' ORDER BY created_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT;END IF;
 RETURN jsonb_build_object('items',items,'expiredReceipts',n);
END;$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA community,identity FROM PUBLIC;
DO $$DECLARE entry record;BEGIN
 FOR entry IN SELECT DISTINCT r.rolname,p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a JOIN pg_roles r ON r.oid=a.grantee WHERE n.nspname='community' AND p.proname IN('begin_image_before_video','finish_image_before_video','publish_image_before_video') AND a.grantee<>p.proowner LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',entry.signature,entry.rolname);
 END LOOP;
END;$$;
COMMIT;

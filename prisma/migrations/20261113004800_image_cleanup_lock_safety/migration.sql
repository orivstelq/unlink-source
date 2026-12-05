BEGIN;
-- Deletion and foreign-reference rejection must not wait on or erase a publisher's locked image.
CREATE INDEX media_post_id_idx ON identity.media_uploads(post_id);
CREATE OR REPLACE FUNCTION community.publish_image_post(p_session uuid,p_room text,p_title text,p_body text,p_request uuid,p_company text,p_images jsonb) RETURNS TABLE(id uuid,created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;digest text;receipt identity.post_submissions%ROWTYPE; image jsonb; row identity.media_uploads%ROWTYPE; result uuid; image_id uuid;idx integer:=0;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 IF p_request IS NULL OR p_body IS NULL OR length(p_body)>5000 OR jsonb_typeof(p_images) IS DISTINCT FROM 'array' OR jsonb_array_length(p_images) NOT BETWEEN 1 AND 4 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid images';END IF;
 digest:=encode(sha256(convert_to(jsonb_build_array('images-v1',p_room,p_title,p_body,p_company,p_images)::text,'UTF8')),'hex');
 SELECT * INTO receipt FROM identity.post_submissions WHERE account_id=actor AND request_id=p_request AND expires_at>clock_timestamp();
 IF FOUND THEN
  IF receipt.payload_hash<>digest THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Retry changed';END IF;
  IF receipt.post_id IS NULL OR NOT community.public_item_visible(receipt.post_id) THEN RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Post unavailable';END IF;
  RETURN QUERY SELECT receipt.post_id,false;RETURN;
 END IF;
 FOR image IN SELECT value FROM jsonb_array_elements(p_images) LOOP
  IF NOT identity.review_keys(image,ARRAY['id','alt']) OR jsonb_typeof(image->'id') IS DISTINCT FROM 'string' OR (image->>'id') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' OR jsonb_typeof(image->'alt') IS DISTINCT FROM 'string' OR length(btrim(image->>'alt')) NOT BETWEEN 1 AND 300 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid attachment';END IF;
  image_id:=(image->>'id')::uuid;
  SELECT * INTO row FROM identity.media_uploads WHERE media_uploads.id=image_id AND account_id=actor AND state='ready' AND expires_at>clock_timestamp() FOR UPDATE;
  IF row.id IS NULL OR row.account_id IS DISTINCT FROM actor OR row.state<>'ready' OR row.expires_at<=clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Attachment unavailable';END IF;
 END LOOP;
 IF (SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(p_images))<>jsonb_array_length(p_images) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Duplicate image';END IF;
 -- Existing publisher owns Room/company gates, quota, identity and the canonical receipt.
 SELECT published.id INTO result FROM community.publish_post(p_session,p_room,p_title,CASE WHEN p_body='' THEN '[image attachment]' ELSE p_body END,p_request,p_company) published;
 UPDATE community.posts SET has_images=true,body=p_body WHERE posts.id=result;
 FOR image IN SELECT value FROM jsonb_array_elements(p_images) LOOP
  UPDATE identity.media_uploads SET state='attached',post_id=result,position=idx,alt_text=image->>'alt' WHERE media_uploads.id=(image->>'id')::uuid;idx:=idx+1;
 END LOOP;
 UPDATE identity.post_submissions SET payload_hash=digest WHERE account_id=actor AND request_id=p_request;
 RETURN QUERY SELECT result,true;
END;$$;

ALTER FUNCTION identity.image_cleanup(integer,boolean,uuid) RENAME TO image_cleanup_before_visibility;
CREATE FUNCTION identity.image_cleanup(p_limit integer,p_dry boolean,p_ack uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;items jsonb;
BEGIN
 result:=identity.image_cleanup_before_visibility(p_limit,p_dry,p_ack);
 IF NOT p_dry AND p_ack IS NULL THEN
  -- SKIP LOCKED may leave expired ready rows unchanged. Never return those as erase work.
  SELECT coalesce(jsonb_agg(e.value ORDER BY e.n),'[]'::jsonb) INTO items FROM jsonb_array_elements(result->'items') WITH ORDINALITY e(value,n) JOIN identity.media_uploads m ON m.id=(e.value->>'id')::uuid WHERE m.state IN('deleted','rejected');
  result:=jsonb_set(result,'{items}',items);
 END IF;
 RETURN result;
END;$$;
REVOKE ALL ON FUNCTION identity.image_cleanup(integer,boolean,uuid),identity.image_cleanup_before_visibility(integer,boolean,uuid) FROM PUBLIC;
COMMIT;

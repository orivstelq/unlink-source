BEGIN;
-- Upload ownership and object keys never join public profiles or Insider.
CREATE TABLE identity.media_uploads (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), object_key uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
 account_id uuid REFERENCES identity.accounts(id) ON DELETE SET NULL,
 request_id uuid, input_hash text CHECK(input_hash IS NULL OR input_hash ~ '^[a-f0-9]{64}$'),
 post_id uuid REFERENCES community.posts(id) ON DELETE SET NULL,
 state text NOT NULL DEFAULT 'processing' CHECK(state IN('processing','ready','attached','rejected','deleted')),
 width integer CHECK(width BETWEEN 1 AND 2048), height integer CHECK(height BETWEEN 1 AND 2048),
 byte_size integer CHECK(byte_size BETWEEN 1 AND 5242880),
 alt_text varchar(300) NOT NULL DEFAULT '', position integer CHECK(position BETWEEN 0 AND 3),
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(), expires_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()+interval '1 hour',
 deleted_at timestamptz(3), bytes_deleted_at timestamptz(3),
 UNIQUE(account_id,request_id),
 CHECK(state NOT IN('ready','attached') OR (width IS NOT NULL AND height IS NOT NULL AND byte_size IS NOT NULL)),
 CHECK(state<>'attached' OR (post_id IS NOT NULL AND position IS NOT NULL AND length(btrim(alt_text)) BETWEEN 1 AND 300))
);
CREATE UNIQUE INDEX media_post_position_idx ON identity.media_uploads(post_id,position) WHERE state='attached';
CREATE INDEX media_account_state_idx ON identity.media_uploads(account_id,state);
CREATE INDEX media_cleanup_idx ON identity.media_uploads(state,expires_at,id);
ALTER TABLE identity.media_uploads ENABLE ROW LEVEL SECURITY;
CREATE TABLE identity.media_limits(account_id uuid PRIMARY KEY REFERENCES identity.accounts(id) ON DELETE CASCADE,window_started_at timestamptz(3) NOT NULL,count integer NOT NULL CHECK(count BETWEEN 1 AND 20));
ALTER TABLE identity.media_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE community.posts ADD COLUMN has_images boolean NOT NULL DEFAULT false;
ALTER TABLE community.posts DROP CONSTRAINT posts_body_nonempty;
ALTER TABLE community.posts ADD CONSTRAINT posts_body_nonempty CHECK(length(btrim(body))>0 OR (has_images AND NOT is_reply));
ALTER TABLE community.posts ADD CONSTRAINT posts_images_root CHECK(NOT has_images OR NOT is_reply);

CREATE FUNCTION community.begin_image(p_session uuid,p_request uuid,p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; prior identity.media_uploads%ROWTYPE; quota identity.media_limits%ROWTYPE; v_id uuid;v_key uuid;instant timestamptz;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 IF p_request IS NULL OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid upload';END IF;
 instant:=clock_timestamp();
 SELECT * INTO prior FROM identity.media_uploads WHERE account_id=actor AND request_id=p_request FOR UPDATE;
 IF FOUND THEN
  IF prior.input_hash<>p_hash THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Upload retry changed';END IF;
  IF prior.state NOT IN('ready','attached') OR (prior.state='ready' AND prior.expires_at<=instant) THEN RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Upload unavailable; use a new request';END IF;
  RETURN jsonb_build_object('id',prior.id,'created',false,'width',prior.width,'height',prior.height);
 END IF;
 IF (SELECT count(*) FROM identity.media_uploads WHERE account_id=actor AND state IN('processing','ready'))>=8 OR
    (SELECT coalesce(sum(byte_size),0) FROM identity.media_uploads WHERE account_id=actor AND state IN('processing','ready','attached'))>=52428800 THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Upload capacity reached';END IF;
 SELECT * INTO quota FROM identity.media_limits WHERE account_id=actor;
 IF FOUND AND quota.window_started_at>instant-interval '1 hour' THEN
  IF quota.count>=20 THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Upload rate reached';END IF;
  UPDATE identity.media_limits SET count=count+1 WHERE account_id=actor;
 ELSE INSERT INTO identity.media_limits VALUES(actor,instant,1) ON CONFLICT(account_id) DO UPDATE SET window_started_at=EXCLUDED.window_started_at,count=1;END IF;
 INSERT INTO identity.media_uploads(account_id,request_id,input_hash) VALUES(actor,p_request,p_hash) RETURNING id,object_key INTO v_id,v_key;
 RETURN jsonb_build_object('id',v_id,'key',v_key,'created',true);
END;$$;
CREATE FUNCTION community.finish_image(p_session uuid,p_id uuid,p_width integer,p_height integer,p_bytes integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 IF p_width IS NULL OR p_width NOT BETWEEN 1 AND 2048 OR p_height IS NULL OR p_height NOT BETWEEN 1 AND 2048 OR p_bytes IS NULL OR p_bytes NOT BETWEEN 1 AND 5242880 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid processed image';END IF;
 IF (SELECT coalesce(sum(byte_size),0) FROM identity.media_uploads WHERE account_id=actor AND state IN('ready','attached'))+p_bytes>52428800 THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Upload capacity reached';END IF;
 UPDATE identity.media_uploads SET state='ready',width=p_width,height=p_height,byte_size=p_bytes WHERE id=p_id AND account_id=actor AND state='processing' AND expires_at>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Upload unavailable';END IF;
END;$$;
CREATE FUNCTION community.discard_image(p_session uuid,p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 UPDATE identity.media_uploads SET state=CASE WHEN state='processing' THEN 'rejected' ELSE 'deleted' END,deleted_at=clock_timestamp(),alt_text='',post_id=NULL,position=NULL WHERE id=p_id AND account_id=actor AND state IN('processing','ready','rejected','deleted');
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Upload unavailable';END IF;
END;$$;

CREATE FUNCTION community.publish_image_post(p_session uuid,p_room text,p_title text,p_body text,p_request uuid,p_company text,p_images jsonb) RETURNS TABLE(id uuid,created boolean)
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
  SELECT * INTO row FROM identity.media_uploads WHERE media_uploads.id=image_id FOR UPDATE;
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

CREATE FUNCTION community.post_images(p_posts uuid[]) RETURNS TABLE(post_id uuid,id uuid,width integer,height integer,alt text,"position" integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF p_posts IS NULL OR cardinality(p_posts)>51 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid image batch';END IF;
 RETURN QUERY SELECT m.post_id,m.id,m.width,m.height,m.alt_text::text,m.position FROM identity.media_uploads m WHERE m.post_id=ANY(p_posts) AND m.state='attached' AND community.public_item_visible(m.post_id) ORDER BY m.post_id,m.position;
END;$$;
CREATE FUNCTION community.public_image(p_id uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('key',m.object_key,'bytes',m.byte_size) FROM identity.media_uploads m WHERE m.id=p_id AND m.state='attached' AND community.public_item_visible(m.post_id);
$$;
CREATE FUNCTION community.review_images(p_session uuid,p_post uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM 1 FROM identity.community_actor(p_session,true);
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.id,'width',m.width,'height',m.height,'alt',m.alt_text) ORDER BY m.position),'[]'::jsonb) FROM identity.media_uploads m JOIN community.posts p ON p.id=m.post_id WHERE p.id=p_post AND p.deleted_at IS NULL AND p.purged_at IS NULL AND m.state='attached');
END;$$;
CREATE FUNCTION community.review_image(p_session uuid,p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM 1 FROM identity.community_actor(p_session,true);
 RETURN (SELECT jsonb_build_object('key',m.object_key,'bytes',m.byte_size) FROM identity.media_uploads m JOIN community.posts p ON p.id=m.post_id WHERE m.id=p_id AND m.state='attached' AND p.deleted_at IS NULL AND p.purged_at IS NULL);
END;$$;

CREATE FUNCTION identity.detach_post_images() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='DELETE' OR NEW.deleted_at IS NOT NULL OR NEW.purged_at IS NOT NULL THEN
  UPDATE identity.media_uploads SET state='deleted',post_id=NULL,alt_text='',position=NULL,deleted_at=clock_timestamp() WHERE post_id=OLD.id;
 END IF;
 RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END;$$;
CREATE TRIGGER post_image_delete BEFORE DELETE ON community.posts FOR EACH ROW EXECUTE FUNCTION identity.detach_post_images();
CREATE TRIGGER post_image_redaction AFTER UPDATE OF deleted_at,purged_at ON community.posts FOR EACH ROW EXECUTE FUNCTION identity.detach_post_images();
CREATE FUNCTION identity.detach_account_images() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 UPDATE identity.media_uploads SET state='deleted',account_id=NULL,request_id=NULL,input_hash=NULL,post_id=NULL,alt_text='',position=NULL,deleted_at=clock_timestamp() WHERE account_id=OLD.id;
 RETURN OLD;
END;$$;
CREATE TRIGGER account_image_delete BEFORE DELETE ON identity.accounts FOR EACH ROW EXECUTE FUNCTION identity.detach_account_images();

-- Durable queue: mark inaccessible first, erase bytes next, acknowledge only after success.
CREATE FUNCTION identity.image_cleanup(p_limit integer,p_dry boolean,p_ack uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE keys jsonb;expired integer;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 OR p_dry IS NULL OR (p_ack IS NOT NULL AND p_dry) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid cleanup';END IF;
 IF p_ack IS NOT NULL THEN
  UPDATE identity.media_uploads SET bytes_deleted_at=clock_timestamp() WHERE id=p_ack AND state IN('deleted','rejected');
  DELETE FROM identity.media_uploads WHERE id=p_ack AND bytes_deleted_at IS NOT NULL AND (account_id IS NULL OR created_at<=clock_timestamp()-interval '24 hours');
  RETURN '{}';
 END IF;
 IF NOT p_dry THEN
  UPDATE identity.media_uploads SET state='deleted',deleted_at=clock_timestamp(),post_id=NULL,alt_text='',position=NULL WHERE id IN(SELECT id FROM identity.media_uploads WHERE state IN('processing','ready') AND expires_at<=clock_timestamp() ORDER BY expires_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',q.id,'key',q.object_key)),'[]'::jsonb) INTO keys FROM (
  SELECT id,object_key FROM identity.media_uploads WHERE (state IN('deleted','rejected') AND (bytes_deleted_at IS NULL OR account_id IS NULL OR created_at<=clock_timestamp()-interval '24 hours')) OR (state IN('processing','ready') AND expires_at<=clock_timestamp()) ORDER BY created_at,id LIMIT p_limit)q;
 RETURN jsonb_build_object('items',keys);
END;$$;
REVOKE ALL ON ALL TABLES IN SCHEMA identity FROM PUBLIC;
REVOKE ALL ON FUNCTION community.begin_image(uuid,uuid,text),community.finish_image(uuid,uuid,integer,integer,integer),community.discard_image(uuid,uuid),community.publish_image_post(uuid,text,text,text,uuid,text,jsonb),community.post_images(uuid[]),community.public_image(uuid),community.review_images(uuid,uuid),community.review_image(uuid,uuid),identity.detach_post_images(),identity.detach_account_images(),identity.image_cleanup(integer,boolean,uuid) FROM PUBLIC;
COMMIT;

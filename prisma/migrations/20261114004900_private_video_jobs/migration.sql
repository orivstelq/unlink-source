BEGIN;
ALTER TABLE identity.media_uploads ADD COLUMN kind text NOT NULL DEFAULT 'image' CHECK(kind IN('image','video'));
ALTER TABLE identity.media_uploads DROP CONSTRAINT media_uploads_byte_size_check;
ALTER TABLE identity.media_uploads ADD CONSTRAINT media_uploads_byte_size_check CHECK(byte_size BETWEEN 1 AND 16777216 AND (kind='video' OR byte_size<=5242880));
CREATE TABLE identity.video_jobs(
 media_id uuid PRIMARY KEY REFERENCES identity.media_uploads(id) ON DELETE CASCADE,
 state text NOT NULL DEFAULT 'uploaded' CHECK(state IN('uploaded','queued','processing','ready','failed','deleted')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
 lease_token uuid,lease_until timestamptz(3),
 duration_ms integer CHECK(duration_ms BETWEEN 1 AND 10100),has_audio boolean,
 transcript text NOT NULL DEFAULT '' CHECK(length(transcript)<=5000),
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 CHECK((state='processing')=(lease_token IS NOT NULL AND lease_until IS NOT NULL)),
 CHECK((lease_token IS NULL)=(lease_until IS NULL)),
 CHECK(state<>'ready' OR (duration_ms IS NOT NULL AND has_audio IS NOT NULL))
);
CREATE INDEX video_jobs_claim_idx ON identity.video_jobs(state,created_at,media_id);
CREATE TABLE identity.video_objects(
 object_key uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 media_id uuid NOT NULL REFERENCES identity.media_uploads(id) ON DELETE CASCADE,
 variant text NOT NULL CHECK(variant IN('source','video','poster')),
 attempt integer NOT NULL CHECK(attempt BETWEEN 0 AND 3),
 byte_size integer CHECK(byte_size BETWEEN 1 AND 16777216),
 sha256 text CHECK(sha256 ~ '^[a-f0-9]{64}$'),
 delete_requested boolean NOT NULL DEFAULT false,deleted_at timestamptz(3),
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(media_id,variant,attempt),
 CHECK((variant='source' AND attempt=0 AND byte_size<=8388608) OR (variant='video' AND attempt>0) OR (variant='poster' AND attempt>0 AND (byte_size IS NULL OR byte_size<=5242880)))
);
CREATE INDEX video_objects_cleanup_idx ON identity.video_objects(delete_requested,created_at,object_key);
ALTER TABLE identity.video_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.video_objects ENABLE ROW LEVEL SECURITY;

-- Fixed conservative reservations include the original and both output variants.
CREATE FUNCTION identity.media_capacity(p_account uuid) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT sum(CASE WHEN state='processing' THEN 5242880 ELSE coalesce(byte_size,0) END) FROM identity.media_uploads WHERE kind='image' AND account_id=p_account AND state IN('processing','ready','attached')),0)
 +coalesce((SELECT sum(CASE WHEN j.state IN('uploaded','queued','processing') THEN 30408704 ELSE
  (SELECT coalesce(sum(coalesce(o.byte_size,CASE o.variant WHEN 'source' THEN 8388608 WHEN 'video' THEN 16777216 ELSE 5242880 END)),0) FROM identity.video_objects o WHERE o.media_id=m.id AND o.deleted_at IS NULL) END)
  FROM identity.media_uploads m JOIN identity.video_jobs j ON j.media_id=m.id WHERE m.account_id=p_account),0);
$$;
ALTER FUNCTION community.begin_image(uuid,uuid,text) RENAME TO begin_image_before_video;
CREATE FUNCTION community.begin_image(p_session uuid,p_request uuid,p_hash text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 IF EXISTS(SELECT 1 FROM identity.media_uploads WHERE account_id=actor AND request_id=p_request AND kind='video') THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Media kind changed';END IF;
 IF NOT EXISTS(SELECT 1 FROM identity.media_uploads WHERE account_id=actor AND request_id=p_request AND created_at>clock_timestamp()-interval '24 hours') AND identity.media_capacity(actor)+5242880>52428800 THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Media capacity reached';END IF;
 RETURN community.begin_image_before_video(p_session,p_request,p_hash);
END;$$;
ALTER FUNCTION community.finish_image(uuid,uuid,integer,integer,integer) RENAME TO finish_image_before_video;
CREATE FUNCTION community.finish_image(p_session uuid,p_id uuid,p_width integer,p_height integer,p_bytes integer) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM identity.media_uploads WHERE id=p_id AND kind='image') THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Image unavailable';END IF;
 PERFORM community.finish_image_before_video(p_session,p_id,p_width,p_height,p_bytes);
END;$$;

CREATE FUNCTION community.begin_video(p_session uuid,p_request uuid,p_hash text,p_bytes integer,p_source_hash text,p_transcript text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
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
  (SELECT coalesce(sum(CASE WHEN state IN('uploaded','queued','processing') THEN 30408704 ELSE 0 END),0) FROM identity.video_jobs)>506462208 THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Video capacity reached';END IF;
 v:=community.begin_image_before_video(p_session,p_request,p_hash);
 UPDATE identity.media_uploads SET kind='video' WHERE id=(v->>'id')::uuid RETURNING * INTO m;
 INSERT INTO identity.video_jobs(media_id,transcript) VALUES(m.id,p_transcript);
 INSERT INTO identity.video_objects(media_id,variant,attempt,byte_size,sha256) VALUES(m.id,'source',0,p_bytes,p_source_hash) RETURNING object_key INTO source;
 RETURN jsonb_build_object('id',m.id,'created',true,'state','uploaded','key',source);
END;$$;
CREATE FUNCTION community.queue_video(p_session uuid,p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 PERFORM 1 FROM identity.media_uploads WHERE id=p_id AND account_id=actor AND kind='video' AND state='processing' AND expires_at>clock_timestamp() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Video unavailable';END IF;
 UPDATE identity.video_jobs SET state='queued',updated_at=clock_timestamp() WHERE media_id=p_id AND state='uploaded';
END;$$;
CREATE FUNCTION community.video_status(p_session uuid,p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 RETURN (SELECT jsonb_build_object('id',m.id,'state',CASE WHEN m.state IN('ready','attached','deleted','rejected') THEN m.state ELSE j.state END,'width',m.width,'height',m.height,'durationMs',j.duration_ms,'hasAudio',j.has_audio,'transcript',j.transcript)
 FROM identity.media_uploads m JOIN identity.video_jobs j ON j.media_id=m.id WHERE m.id=p_id AND m.account_id=actor);
END;$$;

CREATE FUNCTION identity.detach_video() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.kind='video' AND NEW.state IN('deleted','rejected') THEN
  UPDATE identity.video_jobs SET state=CASE WHEN NEW.state='deleted' THEN 'deleted' ELSE 'failed' END,lease_token=NULL,lease_until=NULL,transcript='',updated_at=clock_timestamp() WHERE media_id=NEW.id;
  UPDATE identity.video_objects SET delete_requested=true WHERE media_id=NEW.id;
 END IF;
 RETURN NEW;
END;$$;
CREATE TRIGGER media_video_detach AFTER UPDATE OF state ON identity.media_uploads FOR EACH ROW EXECUTE FUNCTION identity.detach_video();

-- Worker operations expose only job/object identifiers, never an account or session.
CREATE FUNCTION community.claim_video() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE m identity.media_uploads%ROWTYPE;j identity.video_jobs%ROWTYPE;token uuid;v uuid;p uuid;s identity.video_objects%ROWTYPE;
BEGIN
 PERFORM pg_advisory_xact_lock(1936617316,1701737700);
 SELECT m0.* INTO m FROM identity.media_uploads m0 JOIN identity.video_jobs j0 ON j0.media_id=m0.id
 WHERE m0.state='processing' AND m0.account_id IS NOT NULL AND m0.expires_at>clock_timestamp() AND j0.state='queued' AND j0.attempts<3
 AND NOT EXISTS(SELECT 1 FROM identity.video_objects o WHERE o.media_id=m0.id AND o.attempt>0 AND o.deleted_at IS NULL)
 ORDER BY j0.created_at,j0.media_id LIMIT 1 FOR UPDATE OF m0 SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL;END IF;
 SELECT * INTO j FROM identity.video_jobs WHERE media_id=m.id FOR UPDATE;
 token:=gen_random_uuid();
 UPDATE identity.video_jobs SET attempts=attempts+1,state='processing',lease_token=token,lease_until=clock_timestamp()+interval '90 seconds',updated_at=clock_timestamp() WHERE media_id=m.id RETURNING * INTO j;
 INSERT INTO identity.video_objects(media_id,variant,attempt) VALUES(m.id,'video',j.attempts) RETURNING object_key INTO v;
 INSERT INTO identity.video_objects(media_id,variant,attempt) VALUES(m.id,'poster',j.attempts) RETURNING object_key INTO p;
 SELECT * INTO s FROM identity.video_objects WHERE media_id=m.id AND variant='source';
 RETURN jsonb_build_object('id',m.id,'lease',token,'attempt',j.attempts,'source',s.object_key,'inputBytes',s.byte_size,'inputHash',s.sha256,'video',v,'poster',p);
END;$$;
CREATE FUNCTION community.finish_video(p_id uuid,p_lease uuid,p_result jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE m identity.media_uploads%ROWTYPE;j identity.video_jobs%ROWTYPE;
BEGIN
 SELECT * INTO m FROM identity.media_uploads WHERE id=p_id FOR UPDATE;
 SELECT * INTO j FROM identity.video_jobs WHERE media_id=p_id FOR UPDATE;
 IF m.kind IS DISTINCT FROM 'video' OR m.state<>'processing' OR m.account_id IS NULL OR j.state<>'processing' OR j.lease_token IS DISTINCT FROM p_lease OR j.lease_until<=clock_timestamp() THEN RETURN false;END IF;
 IF identity.review_keys(p_result,ARRAY['width','height','bytes','posterBytes','durationMs','hasAudio','sha256','posterSha256']) IS DISTINCT FROM true OR
 EXISTS(SELECT 1 FROM jsonb_each(p_result) e WHERE jsonb_typeof(e.value) IS DISTINCT FROM CASE WHEN e.key='hasAudio' THEN 'boolean' WHEN e.key IN('sha256','posterSha256') THEN 'string' ELSE 'number' END) OR
 (p_result->>'width')::integer NOT BETWEEN 2 AND 640 OR (p_result->>'height')::integer NOT BETWEEN 2 AND 640 OR
 (p_result->>'width')::bigint*(p_result->>'height')::bigint>230400 OR
 (p_result->>'bytes')::integer NOT BETWEEN 1 AND 16777216 OR (p_result->>'posterBytes')::integer NOT BETWEEN 1 AND 5242880 OR
 (p_result->>'durationMs')::integer NOT BETWEEN 1 AND 10100 OR jsonb_typeof(p_result->'hasAudio') IS DISTINCT FROM 'boolean' OR
 (p_result->>'sha256') !~ '^[a-f0-9]{64}$' OR (p_result->>'posterSha256') !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid output';END IF;
 UPDATE identity.video_objects SET byte_size=(p_result->>'bytes')::integer,sha256=p_result->>'sha256' WHERE media_id=p_id AND attempt=j.attempts AND variant='video';
 UPDATE identity.video_objects SET byte_size=(p_result->>'posterBytes')::integer,sha256=p_result->>'posterSha256' WHERE media_id=p_id AND attempt=j.attempts AND variant='poster';
 UPDATE identity.media_uploads SET state='ready',object_key=(SELECT object_key FROM identity.video_objects WHERE media_id=p_id AND variant='video' AND attempt=j.attempts),width=(p_result->>'width')::integer,height=(p_result->>'height')::integer,byte_size=(p_result->>'bytes')::integer,expires_at=clock_timestamp()+interval '1 hour' WHERE id=p_id;
 UPDATE identity.video_jobs SET state='ready',lease_token=NULL,lease_until=NULL,duration_ms=(p_result->>'durationMs')::integer,has_audio=(p_result->>'hasAudio')::boolean,updated_at=clock_timestamp() WHERE media_id=p_id;
 UPDATE identity.video_objects SET delete_requested=true WHERE media_id=p_id AND variant='source';
 RETURN true;
END;$$;
CREATE FUNCTION community.fail_video(p_id uuid,p_lease uuid,p_terminal boolean DEFAULT false) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE m identity.media_uploads%ROWTYPE;j identity.video_jobs%ROWTYPE;
BEGIN
 SELECT * INTO m FROM identity.media_uploads WHERE id=p_id FOR UPDATE;
 SELECT * INTO j FROM identity.video_jobs WHERE media_id=p_id FOR UPDATE;
 IF j.state IS DISTINCT FROM 'processing' OR j.lease_token IS DISTINCT FROM p_lease THEN RETURN;END IF;
 UPDATE identity.video_objects SET delete_requested=true WHERE media_id=p_id AND attempt=j.attempts;
 UPDATE identity.video_jobs SET state='queued',lease_token=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE media_id=p_id;
 IF j.attempts>=3 OR p_terminal THEN UPDATE identity.media_uploads SET state='rejected',deleted_at=clock_timestamp() WHERE id=p_id;END IF;
END;$$;
CREATE FUNCTION community.recover_videos(p_limit integer) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item record;n integer:=0;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid recovery batch';END IF;
 FOR item IN SELECT m.id,j.lease_token FROM identity.media_uploads m JOIN identity.video_jobs j ON j.media_id=m.id WHERE j.state='processing' AND j.lease_until<=clock_timestamp() ORDER BY j.lease_until LIMIT p_limit FOR UPDATE OF m SKIP LOCKED LOOP
  PERFORM community.fail_video(item.id,item.lease_token,false);n:=n+1;
 END LOOP;
 RETURN n;
END;$$;

CREATE FUNCTION identity.video_cleanup(p_limit integer,p_dry boolean,p_ack uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE items jsonb;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 OR p_dry IS NULL OR (p_dry AND p_ack IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid cleanup';END IF;
 IF p_ack IS NOT NULL THEN
  UPDATE identity.video_objects SET deleted_at=clock_timestamp() WHERE object_key=p_ack AND delete_requested;
  DELETE FROM identity.media_uploads m WHERE kind='video' AND state IN('rejected','deleted') AND (account_id IS NULL OR created_at<clock_timestamp()-interval '24 hours') AND NOT EXISTS(SELECT 1 FROM identity.video_objects o WHERE o.media_id=m.id AND o.deleted_at IS NULL);
  RETURN '{}';
 END IF;
 IF NOT p_dry THEN UPDATE identity.media_uploads SET state='deleted',deleted_at=clock_timestamp(),alt_text='',post_id=NULL,position=NULL WHERE id IN(SELECT m.id FROM identity.media_uploads m JOIN identity.video_jobs j ON j.media_id=m.id WHERE m.kind='video' AND m.state IN('processing','ready') AND m.expires_at<=clock_timestamp() AND j.state<>'processing' ORDER BY m.expires_at,m.id LIMIT p_limit FOR UPDATE OF m SKIP LOCKED);END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('key',q.object_key,'variant',q.variant)),'[]'::jsonb) INTO items FROM(SELECT o.* FROM identity.video_objects o JOIN identity.media_uploads m ON m.id=o.media_id JOIN identity.video_jobs j ON j.media_id=m.id WHERE o.deleted_at IS NULL AND (o.delete_requested OR (p_dry AND m.state IN('processing','ready') AND m.expires_at<=clock_timestamp() AND j.state<>'processing')) ORDER BY o.created_at,o.object_key LIMIT p_limit)q;
 RETURN jsonb_build_object('items',items);
END;$$;
CREATE FUNCTION community.video_garbage(p_limit integer,p_ack uuid DEFAULT NULL) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$SELECT identity.video_cleanup(p_limit,false,p_ack);$$;

REVOKE ALL ON ALL TABLES IN SCHEMA identity FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA community,identity FROM PUBLIC;
COMMIT;

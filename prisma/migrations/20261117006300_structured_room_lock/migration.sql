BEGIN;
-- Serialize author edits against Room pause/retirement, as publishing already does.
CREATE OR REPLACE FUNCTION community.edit_structured(p_session uuid,p_post uuid,p_input jsonb,p_expected integer,p_request uuid)
RETURNS TABLE(id uuid,applied_revision integer,current_revision integer,changed boolean,replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;author uuid;p community.posts%ROWTYPE;e community.structured_posts%ROWTYPE;receipt identity.structured_edit_requests%ROWTYPE;digest text;instant timestamptz;different boolean;revision integer;quota identity.posting_limits%ROWTYPE;
BEGIN
 IF p_request IS NULL OR p_expected IS NULL OR p_expected NOT BETWEEN 0 AND 2147483646 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Expected revision and request required';END IF;
 SELECT a.account_id,a.profile_id INTO actor,author FROM identity.community_actor(p_session,false)a;
 SELECT * INTO p FROM community.posts WHERE community.posts.id=p_post FOR UPDATE;
 IF p.id IS NULL OR p.profile_id<>author OR p.is_reply OR NOT community.public_item_visible(p_post) THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Editable post unavailable';END IF;
 PERFORM 1 FROM community.rooms WHERE community.rooms.id=p.room_id AND is_open FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Room unavailable for editing';END IF;
 SELECT * INTO e FROM community.structured_posts WHERE post_id=p_post FOR UPDATE;
 IF e.post_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Editable post unavailable';END IF;
 PERFORM community.validate_structured_input(p_input,p.room_id);
 IF p_input->>'kind'<>e.kind THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Format cannot be changed';END IF;
 digest:=encode(sha256(convert_to(jsonb_build_array(p_post,p_expected,p_input)::text,'UTF8')),'hex');instant:=clock_timestamp();
 SELECT * INTO receipt FROM identity.structured_edit_requests q WHERE q.account_id=actor AND q.request_id=p_request;
 IF FOUND AND receipt.expires_at>instant THEN
  IF receipt.payload_hash<>digest OR receipt.post_id<>p_post THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Retry content changed';END IF;
  RETURN QUERY SELECT p_post,receipt.applied_revision,e.version,receipt.changed,true;RETURN;
 END IF;
 IF e.version<>p_expected THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Post changed; load latest version';END IF;
 SELECT * INTO quota FROM identity.posting_limits WHERE account_id=actor;
 IF FOUND AND quota.window_started_at>instant-interval '60 seconds' THEN
  IF quota.count>=5 THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Content change limit reached';END IF;
  UPDATE identity.posting_limits SET count=count+1 WHERE account_id=actor;
 ELSE INSERT INTO identity.posting_limits(account_id,window_started_at,count) VALUES(actor,instant,1) ON CONFLICT(account_id) DO UPDATE SET window_started_at=EXCLUDED.window_started_at,count=1;END IF;
 different:=p.title IS DISTINCT FROM p_input->>'title' OR p.body IS DISTINCT FROM p_input->>'body' OR e.metadata IS DISTINCT FROM p_input->'fieldNote';revision:=e.version;
 IF different THEN
  UPDATE community.posts SET title=p_input->>'title',body=p_input->>'body',moderation_version=moderation_version+1 WHERE community.posts.id=p_post;
  UPDATE community.structured_posts SET field_id=(p_input->'fieldNote'->>'fieldId')::uuid,metadata=p_input->'fieldNote',version=version+1,edited_at=(SELECT updated_at FROM community.posts WHERE community.posts.id=p_post) WHERE post_id=p_post RETURNING version INTO revision;
 END IF;
 DELETE FROM identity.structured_edit_requests q WHERE q.account_id=actor AND q.request_id=p_request;
 INSERT INTO identity.structured_edit_requests VALUES(actor,p_request,p_post,digest,p_expected,revision,different,instant,instant+interval '24 hours');
 RETURN QUERY SELECT p_post,revision,revision,different,false;
END;$$;
COMMIT;

BEGIN;
ALTER TABLE community.structured_posts DROP CONSTRAINT structured_posts_kind_check;
ALTER TABLE community.structured_posts ADD CONSTRAINT structured_posts_kind_check CHECK(kind IN('field-note','crossroads'));
CREATE OR REPLACE FUNCTION community.structured_metadata_valid(p_kind text,p_data jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE k text;v jsonb;
BEGIN
 IF p_kind='crossroads' THEN
  IF p_data IS NULL OR jsonb_typeof(p_data)<>'object' OR octet_length(p_data::text)>16384 OR NOT identity.review_keys(p_data,ARRAY['fieldId','choices','question']) THEN RETURN false;END IF;
  IF jsonb_typeof(p_data->'choices')<>'array' THEN RETURN false;END IF;
  IF jsonb_array_length(p_data->'choices') NOT BETWEEN 2 AND 4 OR jsonb_typeof(p_data->'fieldId') NOT IN('string','null') OR jsonb_typeof(p_data->'question') NOT IN('string','null') THEN RETURN false;END IF;
  IF p_data->>'fieldId' IS NOT NULL AND (p_data->>'fieldId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN RETURN false;END IF;
  IF p_data->>'question' IS NOT NULL AND NOT community.interview_text_valid(p_data->>'question',1,800) THEN RETURN false;END IF;
  FOR v IN SELECT * FROM jsonb_array_elements(p_data->'choices') LOOP
   IF jsonb_typeof(v)<>'object' OR NOT identity.review_keys(v,ARRAY['name','tradeoffs']) OR jsonb_typeof(v->'name')<>'string' OR jsonb_typeof(v->'tradeoffs')<>'string' OR NOT community.interview_text_valid(v->>'name',1,80) OR NOT community.interview_text_valid(v->>'tradeoffs',1,600) THEN RETURN false;END IF;
  END LOOP;
  RETURN (SELECT count(DISTINCT lower(x->>'name')) FROM jsonb_array_elements(p_data->'choices')x)=jsonb_array_length(p_data->'choices');
 END IF;
 IF p_kind IS DISTINCT FROM 'field-note' OR p_data IS NULL OR jsonb_typeof(p_data)<>'object' OR octet_length(p_data::text)>16384 OR NOT identity.review_keys(p_data,ARRAY['fieldId','context','careerStage','surprise','misconceptions','wishKnown','advice']) THEN RETURN false;END IF;
 FOR k,v IN SELECT * FROM jsonb_each(p_data) LOOP
  IF jsonb_typeof(v)='null' THEN CONTINUE;END IF;
  IF jsonb_typeof(v)<>'string' THEN RETURN false;END IF;
  IF k='fieldId' THEN IF (v#>>'{}') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN RETURN false;END IF;
  ELSIF k='careerStage' THEN IF (v#>>'{}') NOT IN('learning','starting_out','experienced','changing_direction','other','prefer_not_to_say') THEN RETURN false;END IF;
  ELSIF NOT community.interview_text_valid(v#>>'{}',1,CASE WHEN k='context' THEN 80 ELSE 600 END) THEN RETURN false;END IF;
 END LOOP;
 RETURN true;
END;$$;
CREATE OR REPLACE FUNCTION community.validate_structured_input(p_input jsonb,p_room uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE f uuid;BEGIN
 IF p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR octet_length(p_input::text)>32768 OR NOT identity.review_keys(p_input,ARRAY['kind','title','body',(CASE WHEN p_input->>'kind'='field-note' THEN 'fieldNote' ELSE 'crossroads' END)]) OR NOT coalesce(p_input->>'kind' IN('field-note','crossroads'),false) OR jsonb_typeof(p_input->'title')<>'string' OR jsonb_typeof(p_input->'body')<>'string' OR NOT community.interview_text_valid(p_input->>'title',1,150) OR NOT community.interview_text_valid(p_input->>'body',1,3000) OR NOT community.structured_metadata_valid(p_input->>'kind',p_input->(CASE WHEN p_input->>'kind'='field-note' THEN 'fieldNote' ELSE 'crossroads' END)) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact bounded structured fields required';END IF;
 f:=(p_input->(CASE WHEN p_input->>'kind'='field-note' THEN 'fieldNote' ELSE 'crossroads' END)->>'fieldId')::uuid;
 IF f IS NOT NULL THEN
  PERFORM 1 FROM community.fields WHERE id=f AND status='active' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Public field unavailable';END IF;
  IF NOT EXISTS(SELECT 1 FROM community.rooms r WHERE r.id=p_room AND r.is_open AND (r.is_shared OR EXISTS(SELECT 1 FROM community.room_fields rf WHERE rf.room_id=r.id AND rf.field_id=f))) THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Field does not belong to this Room';END IF;
 END IF;
END;$$;
CREATE OR REPLACE FUNCTION community.publish_structured(p_session uuid,p_input jsonb,p_request uuid) RETURNS TABLE(id uuid,created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_id uuid;v_created boolean;v_room uuid;v_hash text;v_previous text;
BEGIN
 IF p_input IS NULL OR NOT identity.review_keys(p_input,ARRAY['roomSlug','kind','title','body',(CASE WHEN p_input->>'kind'='field-note' THEN 'fieldNote' ELSE 'crossroads' END)]) OR jsonb_typeof(p_input->'roomSlug')<>'string' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact structured input required';END IF;
 SELECT r.id INTO v_room FROM community.rooms r WHERE r.slug=p_input->>'roomSlug' AND r.is_open FOR SHARE;
 IF v_room IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Room unavailable';END IF;
 PERFORM community.validate_structured_input(p_input-'roomSlug',v_room);
 v_hash:=encode(sha256(convert_to(p_input::text,'UTF8')),'hex');
 SELECT q.id,q.created INTO v_id,v_created FROM community.publish_post_before_structured(p_session,p_input->>'roomSlug',p_input->>'title',p_input->>'body',p_request,NULL)q;
 IF NOT v_created THEN
  SELECT q.structured_hash INTO v_previous FROM identity.post_submissions q JOIN identity.auth_sessions s ON s.user_id=q.account_id WHERE s.id=p_session AND q.request_id=p_request;
  IF v_previous IS DISTINCT FROM v_hash THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Submission format or content changed';END IF;
  IF NOT community.public_item_visible(v_id) OR NOT EXISTS(SELECT 1 FROM community.structured_posts WHERE post_id=v_id) THEN RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Post unavailable';END IF;
 ELSE
  INSERT INTO community.structured_posts(post_id,kind,field_id,metadata) VALUES(v_id,p_input->>'kind',(p_input->(CASE WHEN p_input->>'kind'='field-note' THEN 'fieldNote' ELSE 'crossroads' END)->>'fieldId')::uuid,p_input->(CASE WHEN p_input->>'kind'='field-note' THEN 'fieldNote' ELSE 'crossroads' END));
  UPDATE identity.post_submissions q SET structured_hash=v_hash FROM identity.auth_sessions s WHERE s.id=p_session AND s.user_id=q.account_id AND q.request_id=p_request;
 END IF;
 RETURN QUERY SELECT v_id,v_created;
END;$$;
CREATE OR REPLACE FUNCTION community.own_structured(p_session uuid,p_post uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE author uuid;p community.posts%ROWTYPE;e community.structured_posts%ROWTYPE;r text;
BEGIN
 SELECT a.profile_id INTO author FROM identity.community_actor(p_session,false)a;
 SELECT * INTO p FROM community.posts WHERE id=p_post FOR SHARE;
 IF p.id IS NULL OR p.profile_id<>author OR p.is_reply OR NOT community.public_item_visible(p_post) THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Editable post unavailable';END IF;
 SELECT * INTO e FROM community.structured_posts WHERE post_id=p_post;
 IF e.post_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Editable post unavailable';END IF;
 SELECT slug INTO r FROM community.rooms WHERE id=p.room_id;
 RETURN jsonb_build_object('id',p_post,'version',e.version,'input',jsonb_build_object('kind',e.kind,'roomSlug',r,'title',p.title,'body',p.body,(CASE WHEN e.kind='field-note' THEN 'fieldNote' ELSE 'crossroads' END),e.metadata));
END;$$;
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
 different:=p.title IS DISTINCT FROM p_input->>'title' OR p.body IS DISTINCT FROM p_input->>'body' OR e.metadata IS DISTINCT FROM p_input->(CASE WHEN p_input->>'kind'='field-note' THEN 'fieldNote' ELSE 'crossroads' END);revision:=e.version;
 IF different THEN
  UPDATE community.posts SET title=p_input->>'title',body=p_input->>'body',moderation_version=moderation_version+1 WHERE community.posts.id=p_post;
  UPDATE community.structured_posts SET field_id=(p_input->(CASE WHEN p_input->>'kind'='field-note' THEN 'fieldNote' ELSE 'crossroads' END)->>'fieldId')::uuid,metadata=p_input->(CASE WHEN p_input->>'kind'='field-note' THEN 'fieldNote' ELSE 'crossroads' END),version=version+1,edited_at=(SELECT updated_at FROM community.posts WHERE community.posts.id=p_post) WHERE post_id=p_post RETURNING version INTO revision;
 END IF;
 DELETE FROM identity.structured_edit_requests q WHERE q.account_id=actor AND q.request_id=p_request;
 INSERT INTO identity.structured_edit_requests VALUES(actor,p_request,p_post,digest,p_expected,revision,different,instant,instant+interval '24 hours');
 RETURN QUERY SELECT p_post,revision,revision,different,false;
END;$$;
CREATE OR REPLACE FUNCTION community.moderation_review(p_session_id uuid,p_post_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;current_meta jsonb;snapshots jsonb;reports jsonb;
BEGIN
 result:=community.moderation_review_before_structured(p_session_id,p_post_id);
 SELECT jsonb_build_object('kind',s.kind,(CASE WHEN s.kind='field-note' THEN 'fieldNote' ELSE 'crossroads' END),s.metadata,'version',s.version) INTO current_meta FROM community.structured_posts s WHERE s.post_id=p_post_id;
 IF current_meta IS NULL AND NOT EXISTS(SELECT 1 FROM identity.post_reports WHERE post_id=p_post_id AND structured_revision IS NOT NULL) THEN RETURN result;END IF;
 SELECT coalesce(jsonb_agg(x.item ORDER BY x.revision DESC),'[]'::jsonb) INTO snapshots FROM(SELECT e.revision,jsonb_build_object('revision',e.revision,'title',e.title,'body',e.body,'kind',e.kind,(CASE WHEN e.kind='field-note' THEN 'fieldNote' ELSE 'crossroads' END),e.metadata,'capturedAt',e.created_at,'expiresAt',e.expires_at) item FROM identity.structured_report_evidence e WHERE e.post_id=p_post_id AND e.expires_at>clock_timestamp() ORDER BY e.revision DESC LIMIT 50)x;
 SELECT coalesce(jsonb_agg(a.value||jsonb_build_object('structuredRevision',r.structured_revision,'structuredEvidenceAvailable',EXISTS(SELECT 1 FROM identity.structured_report_evidence e WHERE e.post_id=p_post_id AND e.revision=r.structured_revision AND e.expires_at>clock_timestamp())) ORDER BY a.n),'[]'::jsonb) INTO reports FROM jsonb_array_elements(result->'reports') WITH ORDINALITY a(value,n) JOIN identity.post_reports r ON r.id=(a.value->>'id')::uuid;
 RETURN jsonb_set(result,'{post}',(result->'post')||jsonb_build_object('structured',current_meta))||jsonb_build_object('reports',reports,'structuredEvidence',snapshots);
END;$$;
CREATE OR REPLACE FUNCTION community.structured_page(p_query text,p_kind text,p_field text,p_room text,p_before timestamptz,p_before_id uuid,p_limit integer)
RETURNS TABLE(id uuid,created_at timestamptz,title text,summary text,slug text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog SET plan_cache_mode=force_custom_plan AS $$
DECLARE terms tsquery;f uuid;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 51 OR (p_before IS NULL)<>(p_before_id IS NULL) OR (p_kind IS NOT NULL AND p_kind NOT IN('field-note','crossroads')) OR length(p_query)>512 OR (p_field IS NOT NULL AND (length(p_field)>64 OR p_field !~ '^[a-z0-9]+(-[a-z0-9]+)*$')) OR (p_room IS NOT NULL AND (length(p_room)>40 OR p_room !~ '^[a-z0-9]+(-[a-z0-9]+)*$')) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded post filters required';END IF;
 IF p_query IS NOT NULL THEN terms:=to_tsquery('simple'::regconfig,p_query);IF numnode(terms) NOT BETWEEN 1 AND 32 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded terms required';END IF;END IF;
 IF p_field IS NOT NULL THEN SELECT x.id INTO f FROM community.fields x WHERE x.slug=p_field AND x.status='active';IF f IS NULL THEN RETURN;END IF;END IF;
 RETURN QUERY SELECT p.id,p.created_at,p.title::text,left(p.body,240),p.id::text FROM community.posts p JOIN community.rooms r ON r.id=p.room_id
 WHERE NOT p.is_reply AND p.hidden_at IS NULL AND p.deleted_at IS NULL AND p.purged_at IS NULL AND r.is_open AND (p_room IS NULL OR r.slug=p_room)
 AND (p_kind IS NULL OR EXISTS(SELECT 1 FROM community.structured_posts s WHERE s.post_id=p.id AND s.kind=p_kind))
 AND (f IS NULL OR r.is_shared OR EXISTS(SELECT 1 FROM community.room_fields rf WHERE rf.room_id=r.id AND rf.field_id=f))
 AND (terms IS NULL OR p.id IN(
  SELECT q.id FROM community.posts q WHERE to_tsvector('simple'::regconfig,q.title||' '||q.body)@@terms
  UNION SELECT s.post_id FROM community.structured_posts s WHERE s.search_document@@terms))
 AND community.public_item_visible(p.id) AND(p_before IS NULL OR(p.created_at,p.id)<(p_before,p_before_id))
 ORDER BY p.created_at DESC,p.id DESC LIMIT p_limit;
END;$$;
COMMIT;

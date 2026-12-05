BEGIN;
ALTER TABLE community.structured_posts ADD COLUMN follow_up_created_at timestamptz(3),ADD COLUMN follow_up_edited_at timestamptz(3);
CREATE OR REPLACE FUNCTION community.structured_metadata_valid(p_kind text,p_data jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE k text;v jsonb;
BEGIN
 IF p_kind='crossroads' THEN
  IF p_data IS NULL OR jsonb_typeof(p_data)<>'object' OR octet_length(p_data::text)>16384 OR NOT identity.review_keys(p_data-'followUp',ARRAY['fieldId','choices','question']) THEN RETURN false;END IF;
  IF p_data ? 'followUp' AND p_data->'followUp'<>'null'::jsonb THEN
   v:=p_data->'followUp';
   IF jsonb_typeof(v)<>'object' OR NOT identity.review_keys(v,ARRAY['outcome','narrative']) OR jsonb_typeof(v->'outcome') NOT IN('null','string') OR jsonb_typeof(v->'narrative')<>'string' OR NOT community.interview_text_valid(v->>'narrative',0,1000) THEN RETURN false;END IF;
   IF v->>'outcome' IS NOT NULL AND (v->>'outcome') NOT IN('made_decision','still_deciding','plans_changed','learned','unspecified') THEN RETURN false;END IF;
   IF v->>'outcome' IS NULL AND v->>'narrative'='' THEN RETURN false;END IF;
  END IF;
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
CREATE OR REPLACE FUNCTION community.publish_structured(p_session uuid,p_input jsonb,p_request uuid) RETURNS TABLE(id uuid,created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_id uuid;v_created boolean;v_room uuid;v_hash text;v_previous text;
BEGIN
 IF p_input->>'kind'='crossroads' AND p_input->'crossroads' ? 'followUp' AND p_input->'crossroads'->'followUp'<>'null'::jsonb THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Publish the decision before adding a Follow-Up';END IF;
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
CREATE FUNCTION identity.stamp_crossroads_follow_up() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.kind='crossroads' AND NEW.metadata->'followUp' IS NOT NULL AND NEW.metadata->'followUp'<>'null'::jsonb THEN
  IF TG_OP='INSERT' THEN NEW.follow_up_created_at:=clock_timestamp();NEW.follow_up_edited_at:=NEW.follow_up_created_at;
  ELSIF OLD.metadata->'followUp' IS DISTINCT FROM NEW.metadata->'followUp' THEN NEW.follow_up_created_at:=coalesce(OLD.follow_up_created_at,clock_timestamp());NEW.follow_up_edited_at:=clock_timestamp();
  ELSE NEW.follow_up_created_at:=OLD.follow_up_created_at;NEW.follow_up_edited_at:=OLD.follow_up_edited_at;END IF;
 ELSE NEW.follow_up_created_at:=NULL;NEW.follow_up_edited_at:=NULL;END IF;RETURN NEW;
END;$$;
CREATE TRIGGER stamp_crossroads_follow_up BEFORE INSERT OR UPDATE OF metadata ON community.structured_posts FOR EACH ROW EXECUTE FUNCTION identity.stamp_crossroads_follow_up();
REVOKE ALL ON FUNCTION identity.stamp_crossroads_follow_up() FROM PUBLIC;
COMMIT;

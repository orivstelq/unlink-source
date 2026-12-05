BEGIN;
-- Full Unicode code-point limits must also fit the independent UTF-8 byte cap.
CREATE OR REPLACE FUNCTION community.structured_metadata_valid(p_kind text,p_data jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE k text;v jsonb;
BEGIN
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
 IF p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR octet_length(p_input::text)>32768 OR NOT identity.review_keys(p_input,ARRAY['kind','title','body','fieldNote']) OR p_input->>'kind' IS DISTINCT FROM 'field-note' OR jsonb_typeof(p_input->'title')<>'string' OR jsonb_typeof(p_input->'body')<>'string' OR NOT community.interview_text_valid(p_input->>'title',1,150) OR NOT community.interview_text_valid(p_input->>'body',1,3000) OR NOT community.structured_metadata_valid(p_input->>'kind',p_input->'fieldNote') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact bounded structured fields required';END IF;
 f:=(p_input->'fieldNote'->>'fieldId')::uuid;
 IF f IS NOT NULL THEN
  PERFORM 1 FROM community.fields WHERE id=f AND status='active' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Public field unavailable';END IF;
  IF NOT EXISTS(SELECT 1 FROM community.rooms r WHERE r.id=p_room AND r.is_open AND (r.is_shared OR EXISTS(SELECT 1 FROM community.room_fields rf WHERE rf.room_id=r.id AND rf.field_id=f))) THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Field does not belong to this Room';END IF;
 END IF;
END;$$;
COMMIT;

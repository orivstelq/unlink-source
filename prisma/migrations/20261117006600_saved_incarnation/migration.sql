BEGIN;
ALTER TABLE identity.saved_posts ADD COLUMN item_token uuid NOT NULL DEFAULT gen_random_uuid();
CREATE OR REPLACE FUNCTION community.shelf_command(p_session uuid,p_action text,p_target uuid,p_input jsonb,p_expected integer,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;digest text;receipt identity.shelf_requests%ROWTYPE;s identity.career_shelves%ROWTYPE;entry identity.saved_posts%ROWTYPE;v_shelf uuid;result jsonb;instant timestamptz:=clock_timestamp();
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false)a;
 IF p_request IS NULL OR p_action IS NULL OR p_action NOT IN('create','update','delete','item') OR p_expected IS NULL OR p_expected<0 OR p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR octet_length(p_input::text)>8192 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded shelf operation required';END IF;
 digest:=encode(sha256(convert_to(jsonb_build_array(p_action,p_target,p_input,p_expected)::text,'UTF8')),'hex');
 SELECT * INTO receipt FROM identity.shelf_requests WHERE account_id=actor AND request_id=p_request;
 IF FOUND AND receipt.expires_at>instant THEN IF receipt.payload_hash<>digest THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Retry changed';END IF;RETURN receipt.result;END IF;
 IF p_action IN('create','update') THEN
  IF NOT identity.review_keys(p_input,ARRAY['name','description']) OR jsonb_typeof(p_input->'name')<>'string' OR jsonb_typeof(p_input->'description')<>'string' OR NOT community.interview_text_valid(p_input->>'name',1,80) OR length(p_input->>'description')>240 OR (p_input->>'description')<>btrim(p_input->>'description') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded shelf text required';END IF;
 END IF;
 IF p_action='create' THEN
  IF p_target IS NOT NULL OR p_expected<>0 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='New shelf cannot claim an ID';END IF;
  IF (SELECT count(*) FROM identity.career_shelves WHERE account_id=actor)>=30 THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Shelf limit reached';END IF;
  PERFORM identity.interaction_quota(actor);
  INSERT INTO identity.career_shelves(account_id,name,description) VALUES(actor,p_input->>'name',p_input->>'description') RETURNING * INTO s;
  result:=jsonb_build_object('id',s.id,'version',s.version);
 ELSIF p_action IN('update','delete') THEN
  SELECT * INTO s FROM identity.career_shelves WHERE account_id=actor AND id=p_target FOR UPDATE;
  IF s.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Shelf unavailable';END IF;
  IF s.version<>p_expected THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Shelf changed';END IF;
  PERFORM identity.interaction_quota(actor);
  IF p_action='delete' THEN
   IF p_input<>'{}'::jsonb THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Deletion has no fields';END IF;
   UPDATE identity.saved_posts SET shelf_id=NULL,version=version+1 WHERE account_id=actor AND shelf_id=s.id;DELETE FROM identity.career_shelves WHERE id=s.id;result:=jsonb_build_object('deleted',true);
  ELSE UPDATE identity.career_shelves SET name=p_input->>'name',description=p_input->>'description',version=version+1,updated_at=clock_timestamp() WHERE id=s.id RETURNING * INTO s;result:=jsonb_build_object('id',s.id,'version',s.version);END IF;
 ELSE
  IF NOT identity.review_keys(p_input,ARRAY['shelfId','note','token']) OR jsonb_typeof(p_input->'shelfId') NOT IN('null','string') OR jsonb_typeof(p_input->'note')<>'string' OR length(p_input->>'note')>1000 OR (p_input->>'note')<>btrim(p_input->>'note') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded private annotation required';END IF;
  IF jsonb_typeof(p_input->'token')<>'string' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Saved incarnation required';END IF;
  v_shelf:=(p_input->>'shelfId')::uuid;
  SELECT * INTO entry FROM identity.saved_posts WHERE account_id=actor AND post_id=p_target FOR UPDATE;
  IF entry.post_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Saved item unavailable';END IF;
  IF entry.item_token IS DISTINCT FROM (p_input->>'token')::uuid OR entry.version<>p_expected THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Saved item changed';END IF;
  IF v_shelf IS NOT NULL AND NOT EXISTS(SELECT 1 FROM identity.career_shelves WHERE id=v_shelf AND account_id=actor) THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Shelf unavailable';END IF;
  PERFORM identity.interaction_quota(actor);
  UPDATE identity.saved_posts SET shelf_id=v_shelf,note=p_input->>'note',version=version+1 WHERE account_id=actor AND post_id=p_target RETURNING * INTO entry;
  result:=jsonb_build_object('id',entry.post_id,'version',entry.version);
 END IF;
 DELETE FROM identity.shelf_requests WHERE account_id=actor AND request_id=p_request;
 INSERT INTO identity.shelf_requests VALUES(actor,p_request,digest,result,instant+interval '24 hours');RETURN result;
END;$$;
DROP FUNCTION community.career_saved_page(uuid,uuid,timestamptz,uuid,integer);
CREATE FUNCTION community.career_saved_page(p_session uuid,p_shelf uuid,p_before timestamptz,p_before_id uuid,p_limit integer)
RETURNS TABLE(id uuid,created_at timestamptz,post jsonb,shelf_id uuid,note text,version integer,item_token uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 51 OR (p_before IS NULL)<>(p_before_id IS NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded saved page required';END IF;
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false)a;
 IF p_shelf IS NOT NULL AND NOT EXISTS(SELECT 1 FROM identity.career_shelves WHERE account_id=actor AND career_shelves.id=p_shelf) THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Shelf unavailable';END IF;
 RETURN QUERY SELECT s.post_id,s.created_at,CASE WHEN community.public_item_visible(p.id) THEN
 jsonb_build_object('id',p.id,'title',p.title,'body',p.body,'createdAt',p.created_at,'updatedAt',p.updated_at,'author',jsonb_build_object('id',pr.id,'username',pr.username),'room',jsonb_build_object('id',r.id,'slug',r.slug,'name',r.name,'description',r.description)) END,s.shelf_id,s.note,s.version,s.item_token
 FROM identity.saved_posts s JOIN community.posts p ON p.id=s.post_id JOIN community.profiles pr ON pr.id=p.profile_id JOIN community.rooms r ON r.id=p.room_id
 WHERE s.account_id=actor AND(p_shelf IS NULL OR s.shelf_id=p_shelf) AND(p_before IS NULL OR(s.created_at,s.post_id)<(p_before,p_before_id)) ORDER BY s.created_at DESC,s.post_id DESC LIMIT p_limit;
END;$$;
REVOKE ALL ON FUNCTION community.career_saved_page(uuid,uuid,timestamptz,uuid,integer) FROM PUBLIC;
COMMIT;

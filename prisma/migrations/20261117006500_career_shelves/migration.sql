BEGIN;
CREATE TABLE identity.career_shelves (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,
 name text NOT NULL CHECK(community.interview_text_valid(name,1,80)),description text NOT NULL CHECK(length(description)<=240 AND description=btrim(description)),
 version integer NOT NULL DEFAULT 0 CHECK(version>=0),created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(account_id,id));
CREATE UNIQUE INDEX career_shelves_account_name_idx ON identity.career_shelves(account_id,lower(name));
ALTER TABLE identity.saved_posts ADD COLUMN shelf_id uuid,ADD COLUMN note text NOT NULL DEFAULT '' CHECK(length(note)<=1000 AND note=btrim(note)),ADD COLUMN version integer NOT NULL DEFAULT 0 CHECK(version>=0);
ALTER TABLE identity.saved_posts ADD CONSTRAINT saved_posts_shelf_owner_fk FOREIGN KEY(account_id,shelf_id) REFERENCES identity.career_shelves(account_id,id) ON DELETE RESTRICT;
CREATE INDEX saved_posts_shelf_page_idx ON identity.saved_posts(account_id,shelf_id,created_at DESC,post_id DESC);
CREATE TABLE identity.shelf_requests(account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,request_id uuid NOT NULL,payload_hash text NOT NULL,result jsonb NOT NULL,expires_at timestamptz(3) NOT NULL,PRIMARY KEY(account_id,request_id));
CREATE INDEX shelf_requests_expiry_idx ON identity.shelf_requests(expires_at);
ALTER TABLE identity.career_shelves ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.shelf_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON identity.career_shelves,identity.shelf_requests FROM PUBLIC;
CREATE FUNCTION community.own_shelves(p_session uuid) RETURNS TABLE(id uuid,name text,description text,version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE actor uuid;BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false)a;
 RETURN QUERY SELECT s.id,s.name,s.description,s.version FROM identity.career_shelves s WHERE s.account_id=actor ORDER BY lower(s.name),s.id LIMIT 30;
END;$$;
CREATE FUNCTION community.shelf_command(p_session uuid,p_action text,p_target uuid,p_input jsonb,p_expected integer,p_request uuid) RETURNS jsonb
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
  IF NOT identity.review_keys(p_input,ARRAY['shelfId','note']) OR jsonb_typeof(p_input->'shelfId') NOT IN('null','string') OR jsonb_typeof(p_input->'note')<>'string' OR length(p_input->>'note')>1000 OR (p_input->>'note')<>btrim(p_input->>'note') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded private annotation required';END IF;
  v_shelf:=(p_input->>'shelfId')::uuid;
  SELECT * INTO entry FROM identity.saved_posts WHERE account_id=actor AND post_id=p_target FOR UPDATE;
  IF entry.post_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Saved item unavailable';END IF;
  IF entry.version<>p_expected THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Saved item changed';END IF;
  IF v_shelf IS NOT NULL AND NOT EXISTS(SELECT 1 FROM identity.career_shelves WHERE id=v_shelf AND account_id=actor) THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Shelf unavailable';END IF;
  PERFORM identity.interaction_quota(actor);
  UPDATE identity.saved_posts SET shelf_id=v_shelf,note=p_input->>'note',version=version+1 WHERE account_id=actor AND post_id=p_target RETURNING * INTO entry;
  result:=jsonb_build_object('id',entry.post_id,'version',entry.version);
 END IF;
 DELETE FROM identity.shelf_requests WHERE account_id=actor AND request_id=p_request;
 INSERT INTO identity.shelf_requests VALUES(actor,p_request,digest,result,instant+interval '24 hours');RETURN result;
END;$$;
CREATE FUNCTION community.career_saved_page(p_session uuid,p_shelf uuid,p_before timestamptz,p_before_id uuid,p_limit integer)
RETURNS TABLE(id uuid,created_at timestamptz,post jsonb,shelf_id uuid,note text,version integer) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 51 OR (p_before IS NULL)<>(p_before_id IS NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded saved page required';END IF;
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false)a;
 IF p_shelf IS NOT NULL AND NOT EXISTS(SELECT 1 FROM identity.career_shelves WHERE account_id=actor AND career_shelves.id=p_shelf) THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Shelf unavailable';END IF;
 RETURN QUERY SELECT s.post_id,s.created_at,CASE WHEN community.public_item_visible(p.id) THEN
 jsonb_build_object('id',p.id,'title',p.title,'body',p.body,'createdAt',p.created_at,'updatedAt',p.updated_at,'author',jsonb_build_object('id',pr.id,'username',pr.username),'room',jsonb_build_object('id',r.id,'slug',r.slug,'name',r.name,'description',r.description)) END,s.shelf_id,s.note,s.version
 FROM identity.saved_posts s JOIN community.posts p ON p.id=s.post_id JOIN community.profiles pr ON pr.id=p.profile_id JOIN community.rooms r ON r.id=p.room_id
 WHERE s.account_id=actor AND(p_shelf IS NULL OR s.shelf_id=p_shelf) AND(p_before IS NULL OR(s.created_at,s.post_id)<(p_before,p_before_id)) ORDER BY s.created_at DESC,s.post_id DESC LIMIT p_limit;
END;$$;
ALTER FUNCTION identity.retention_batch(integer,boolean,timestamptz,text) RENAME TO retention_before_shelves;
CREATE FUNCTION identity.retention_batch(p_limit integer,p_dry_run boolean,p_now timestamptz,p_scope text) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE result jsonb;n integer:=0;BEGIN
 result:=identity.retention_before_shelves(p_limit,p_dry_run,p_now,p_scope);IF result->>'status'<>'completed' THEN RETURN result;END IF;
 IF p_scope IN('all','receipts') THEN
 IF p_dry_run THEN SELECT count(*) INTO n FROM(SELECT account_id FROM identity.shelf_requests WHERE expires_at<=p_now LIMIT p_limit)x;
 ELSE DELETE FROM identity.shelf_requests WHERE(account_id,request_id) IN(SELECT account_id,request_id FROM identity.shelf_requests WHERE expires_at<=p_now ORDER BY expires_at,account_id,request_id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS n=ROW_COUNT;END IF;END IF;
 RETURN jsonb_set(result,'{counts}',(result->'counts')||jsonb_build_object('expiredShelfReceipts',n));
END;$$;
REVOKE ALL ON FUNCTION community.own_shelves(uuid),community.shelf_command(uuid,text,uuid,jsonb,integer,uuid),community.career_saved_page(uuid,uuid,timestamptz,uuid,integer),identity.retention_batch(integer,boolean,timestamptz,text),identity.retention_before_shelves(integer,boolean,timestamptz,text) FROM PUBLIC;
COMMIT;

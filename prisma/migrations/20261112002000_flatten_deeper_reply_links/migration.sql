BEGIN;
CREATE OR REPLACE FUNCTION identity.guard_reply_shape() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE root community.posts%ROWTYPE; parent community.posts%ROWTYPE;
BEGIN
 -- Foreign-key actions run after the DELETE command and update only surviving replies.
 IF TG_OP='UPDATE' AND NEW.is_reply AND NEW.root_post_id IS NULL AND OLD.root_post_id IS NOT NULL THEN NEW.thread_removed_at:=clock_timestamp(); RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NEW.parent_id IS NULL AND OLD.parent_id IS NOT NULL THEN RETURN NEW; END IF;
 IF NEW.is_reply AND NEW.root_post_id IS NOT NULL THEN
  SELECT * INTO root FROM community.posts WHERE id=NEW.root_post_id;
  IF NOT FOUND OR root.is_reply OR root.room_id<>NEW.room_id THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Invalid thread'; END IF;
  IF NEW.parent_id IS NULL THEN
   -- FK detachment preserves historical depth; initial replies must start at depth one.
   IF TG_OP='INSERT' AND NEW.depth<>1 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Invalid reply depth'; END IF;
  ELSE
   SELECT * INTO parent FROM community.posts WHERE id=NEW.parent_id;
   IF NOT FOUND OR NOT parent.is_reply OR parent.root_post_id<>NEW.root_post_id OR NEW.depth<>LEAST(parent.depth+1,3) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Invalid reply parent'; END IF;
  END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION community.publish_reply(p_session uuid,p_root uuid,p_parent uuid,p_body text,p_request uuid)
RETURNS TABLE(id uuid,created boolean) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; parent community.posts%ROWTYPE; root community.posts%ROWTYPE; receipt identity.post_submissions%ROWTYPE;
 instant timestamptz; digest text; published uuid; nesting integer:=1; quota identity.posting_limits%ROWTYPE;
 whitespace text:=E' \t\n\r\f\013'||U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
 p_body:=btrim(p_body,whitespace);
 IF p_body IS NULL OR length(p_body) NOT BETWEEN 1 AND 2000 OR p_request IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid reply'; END IF;
 SELECT * INTO actor FROM identity.social_actor(p_session,p_root,true);
 SELECT * INTO root FROM community.posts WHERE community.posts.id=p_root;
 digest:=encode(sha256(convert_to(jsonb_build_array('reply',p_root,p_parent,p_body)::text,'UTF8')),'hex'); instant:=clock_timestamp();
 DELETE FROM identity.post_submissions ps WHERE ps.account_id=actor.account_id AND ps.expires_at<=instant;
 SELECT * INTO receipt FROM identity.post_submissions ps WHERE ps.account_id=actor.account_id AND ps.request_id=p_request;
 IF FOUND THEN
  IF receipt.payload_hash<>digest THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Retry payload changed'; END IF;
  IF receipt.post_id IS NULL OR NOT community.public_item_visible(receipt.post_id) THEN RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Reply unavailable'; END IF;
  RETURN QUERY SELECT receipt.post_id,false; RETURN;
 END IF;
 IF p_parent IS NOT NULL THEN
  SELECT * INTO parent FROM community.posts p WHERE p.id=p_parent FOR SHARE;
  IF NOT FOUND OR NOT parent.is_reply OR parent.root_post_id<>p_root OR NOT community.public_item_visible(p_parent) THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Parent unavailable'; END IF;
  nesting:=LEAST(parent.depth+1,3);
 END IF;
 IF NOT EXISTS(SELECT 1 FROM identity.auth_sessions WHERE identity.auth_sessions.id=p_session AND expires_at>clock_timestamp()) THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Session expired'; END IF;
 SELECT * INTO quota FROM identity.posting_limits WHERE account_id=actor.account_id;
 IF FOUND AND quota.window_started_at>instant-interval '60 seconds' THEN
  IF quota.count>=5 THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Posting limit reached'; END IF;
  UPDATE identity.posting_limits SET count=count+1 WHERE account_id=actor.account_id;
 ELSE INSERT INTO identity.posting_limits VALUES(actor.account_id,instant,1) ON CONFLICT(account_id) DO UPDATE SET window_started_at=EXCLUDED.window_started_at,count=1; END IF;
 INSERT INTO community.posts(profile_id,room_id,title,body,is_reply,root_post_id,parent_id,depth)
 VALUES(actor.profile_id,root.room_id,'Reply',p_body,true,p_root,p_parent,nesting) RETURNING community.posts.id INTO published;
 INSERT INTO identity.post_submissions VALUES(actor.account_id,p_request,published,digest,instant,instant+interval '24 hours');
 RETURN QUERY SELECT published,true;
END;
$$;
COMMIT;

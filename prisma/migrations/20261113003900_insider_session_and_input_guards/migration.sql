BEGIN;
CREATE OR REPLACE FUNCTION insider.mutate(p_session uuid,p_action text,p_target uuid,p_input jsonb,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;topic insider.conversations%ROWTYPE;entry insider.messages%ROWTYPE;parent insider.messages%ROWTYPE;receipt identity.insider_receipts%ROWTYPE;participant uuid;n integer;instant timestamptz;new_id uuid;hash text;
BEGIN
 actor:=identity.insider_actor(p_session,true);
 IF p_action IS NULL OR p_action NOT IN('create','reply','report','delete') OR p_input IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid operation';END IF;
 IF p_action IN('create','reply') THEN
  IF NOT identity.review_keys(p_input,CASE WHEN p_action='create' THEN ARRAY['title','category','body','privacyAcknowledged'] ELSE ARRAY['body','parentId','privacyAcknowledged'] END) OR p_input->'privacyAcknowledged' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(p_input->'body') IS DISTINCT FROM 'string' OR length(btrim(p_input->>'body')) NOT BETWEEN 1 AND (CASE WHEN p_action='create' THEN 5000 ELSE 2000 END) OR p_request IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid contribution';END IF;
  IF p_action='create' AND (jsonb_typeof(p_input->'title') IS DISTINCT FROM 'string' OR length(btrim(p_input->>'title')) NOT BETWEEN 1 AND 150 OR p_input->>'category' IS NULL OR p_input->>'category' NOT IN('culture','management','work_life','career_growth','employee_treatment','other')) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid topic';END IF;
  hash:=encode(sha256(convert_to(p_action||COALESCE(p_target::text,'')||p_input::text,'UTF8')),'hex');
  SELECT * INTO receipt FROM identity.insider_receipts WHERE account_id=actor AND request_id=p_request;
  IF receipt.account_id IS NOT NULL THEN
   IF receipt.payload_hash<>hash THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Retry changed';END IF;
   IF receipt.expires_at<=clock_timestamp() OR NOT EXISTS(SELECT 1 FROM insider.messages m JOIN insider.messages r ON r.id=m.conversation_id JOIN insider.conversations t ON t.id=r.id WHERE m.id=receipt.message_id AND m.hidden_at IS NULL AND m.deleted_at IS NULL AND m.purged_at IS NULL AND r.hidden_at IS NULL AND r.deleted_at IS NULL AND t.closed_at IS NULL) THEN RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Retry expired or content removed';END IF;
   RETURN jsonb_build_object('id',receipt.message_id,'conversationId',(SELECT conversation_id FROM insider.messages WHERE id=receipt.message_id),'replayed',true);
  END IF;
 END IF;
 IF p_action='create' THEN
  PERFORM identity.insider_quota(actor,'create');
  INSERT INTO insider.conversations(title,category) VALUES(btrim(p_input->>'title'),p_input->>'category') RETURNING * INTO topic;
  new_id:=topic.id;
 ELSE
  SELECT m.* INTO entry FROM insider.messages m WHERE m.id=p_target;
  IF entry.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Contribution unavailable';END IF;
  SELECT * INTO topic FROM insider.conversations WHERE id=entry.conversation_id FOR UPDATE;
  SELECT * INTO entry FROM insider.messages WHERE id=p_target FOR UPDATE;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM identity.auth_sessions s WHERE s.id=p_session AND s.expires_at>clock_timestamp()) THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Session expired';END IF;
 IF p_action IN('reply','report') THEN
  IF entry.hidden_at IS NOT NULL OR entry.deleted_at IS NOT NULL OR entry.purged_at IS NOT NULL OR EXISTS(SELECT 1 FROM insider.messages r WHERE r.id=topic.id AND (r.hidden_at IS NOT NULL OR r.deleted_at IS NOT NULL OR r.purged_at IS NOT NULL)) THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Contribution unavailable';END IF;
 END IF;
 IF p_action='reply' THEN
  IF topic.closed_at IS NOT NULL OR p_input->>'parentId' IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Conversation closed';END IF;
  SELECT * INTO parent FROM insider.messages WHERE id=(p_input->>'parentId')::uuid AND conversation_id=topic.id;
  IF parent.id IS NULL OR parent.hidden_at IS NOT NULL OR parent.deleted_at IS NOT NULL OR parent.purged_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Parent unavailable';END IF;
  IF parent.depth>=3 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reply to an earlier level';END IF;
  PERFORM identity.insider_quota(actor,'reply');new_id:=gen_random_uuid();
 END IF;
 IF p_action IN('create','reply') THEN
  SELECT id INTO participant FROM identity.insider_participants WHERE conversation_id=topic.id AND account_id=actor;
  IF participant IS NULL THEN
   UPDATE insider.conversations SET next_alias=next_alias+1 WHERE id=topic.id RETURNING next_alias-1 INTO n;
   INSERT INTO identity.insider_participants(conversation_id,account_id,alias_number) VALUES(topic.id,actor,n) RETURNING id INTO participant;
  END IF;
  INSERT INTO insider.messages(id,conversation_id,participant_id,parent_id,depth,body) VALUES(new_id,topic.id,participant,CASE WHEN p_action='reply' THEN parent.id END,CASE WHEN p_action='reply' THEN parent.depth+1 ELSE 0 END,btrim(p_input->>'body'));
  INSERT INTO identity.insider_receipts(account_id,request_id,payload_hash,message_id) VALUES(actor,p_request,hash,new_id);
  RETURN jsonb_build_object('id',new_id,'conversationId',topic.id,'replayed',false);
 ELSIF p_action='delete' THEN
  IF p_input<>'{}'::jsonb THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Empty deletion input required';END IF;
  IF NOT EXISTS(SELECT 1 FROM identity.insider_participants a WHERE a.id=entry.participant_id AND a.account_id=actor) THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Contribution unavailable';END IF;
  instant:=clock_timestamp();
  UPDATE insider.messages SET body='[removed]',participant_id=NULL,deleted_at=instant,purged_at=COALESCE(purged_at,instant),version=version+1 WHERE id=entry.id;
  IF entry.depth=0 THEN UPDATE insider.conversations SET title='Removed discussion',closed_at=COALESCE(closed_at,instant) WHERE id=topic.id;END IF;
  UPDATE identity.insider_reports SET explanation=NULL,status=CASE WHEN status='pending' THEN 'deleted' ELSE status END,closed_at=COALESCE(closed_at,instant) WHERE message_id=entry.id;
  DELETE FROM identity.insider_receipts WHERE message_id=entry.id;
  INSERT INTO identity.insider_actions(message_id,action,version) VALUES(entry.id,'author_delete',entry.version+1);
  DELETE FROM identity.insider_participants a WHERE a.conversation_id=topic.id AND a.account_id=actor AND NOT EXISTS(SELECT 1 FROM insider.messages m WHERE m.participant_id=a.id);
  RETURN jsonb_build_object('ok',true);
 ELSE
  p_input:=jsonb_build_object('explanation',NULL)||p_input;
  IF NOT identity.review_keys(p_input,ARRAY['reason','explanation']) OR p_input->>'reason' IS NULL OR p_input->>'reason' NOT IN('harassment','hate_abuse','spam','privacy','impersonation','misinformation','other') OR length(p_input->>'explanation')>1000 OR (p_input->'explanation' IS NOT NULL AND p_input->'explanation'<>'null'::jsonb AND jsonb_typeof(p_input->'explanation')<>'string') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid report';END IF;
  IF EXISTS(SELECT 1 FROM identity.insider_reports WHERE account_id=actor AND message_id=entry.id AND status='pending') THEN RETURN jsonb_build_object('ok',true);END IF;
  PERFORM identity.insider_quota(actor,'report');
  INSERT INTO identity.insider_reports(account_id,message_id,reason,explanation) VALUES(actor,entry.id,p_input->>'reason',NULLIF(btrim(p_input->>'explanation'),''));
  RETURN jsonb_build_object('ok',true);
 END IF;
END;$$;
CREATE OR REPLACE FUNCTION insider.moderate(p_session uuid,p_target uuid,p_action text,p_version integer,p_report uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;entry insider.messages%ROWTYPE;topic uuid;instant timestamptz;
BEGIN
 actor:=identity.insider_actor(p_session,true,true);
 IF p_action IS NULL OR p_action NOT IN('hide','restore','dismiss') OR p_version IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid decision';END IF;
 SELECT conversation_id INTO topic FROM insider.messages WHERE id=p_target;PERFORM 1 FROM insider.conversations WHERE id=topic FOR UPDATE;
 SELECT * INTO entry FROM insider.messages WHERE id=p_target FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM identity.auth_sessions s WHERE s.id=p_session AND s.expires_at>clock_timestamp()) THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Session expired';END IF;
 IF entry.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Contribution unavailable';END IF;
 IF entry.version<>p_version THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Review changed';END IF;
 IF entry.deleted_at IS NOT NULL OR entry.purged_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Text removed';END IF;
 instant:=clock_timestamp();
 IF p_action='hide' THEN
  IF entry.hidden_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Already hidden';END IF;
  UPDATE insider.messages SET hidden_at=instant WHERE id=p_target;
  UPDATE identity.insider_reports SET status='actioned',closed_at=instant WHERE message_id=p_target AND status='pending';
 ELSIF p_action='restore' THEN
  IF entry.hidden_at IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Already visible';END IF;
  UPDATE insider.messages SET hidden_at=NULL WHERE id=p_target;
 ELSE
  UPDATE identity.insider_reports SET status='dismissed',closed_at=instant WHERE id=p_report AND message_id=p_target AND status='pending';
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Report resolved';END IF;
 END IF;
 UPDATE insider.messages SET version=version+1 WHERE id=p_target;
 INSERT INTO identity.insider_actions(message_id,actor_id,action,version) VALUES(p_target,actor,p_action,p_version+1);
END;$$;
COMMIT;

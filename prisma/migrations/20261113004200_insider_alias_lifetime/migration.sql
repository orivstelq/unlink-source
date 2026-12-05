BEGIN;
-- Keep an active account's label stable even after all its contributions are redacted.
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
  INSERT INTO identity.insider_actions(message_id,action,version) VALUES(entry.id,'author_delete',entry.version+1);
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
CREATE OR REPLACE FUNCTION identity.retention_batch(p_limit integer,p_dry_run boolean,p_now timestamptz,p_scope text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE result jsonb;item insider.messages%ROWTYPE;n integer:=0;reports integer:=0;actions integer:=0;stones integer:=0;receipts integer:=0;participants integer:=0;
BEGIN
 result:=identity.retention_before_insider(p_limit,p_dry_run,p_now,p_scope);IF result->>'status'<>'completed' THEN RETURN result;END IF;
 IF p_scope IN('all','community') THEN
  IF p_dry_run THEN
   SELECT count(*) INTO n FROM(SELECT 1 FROM insider.messages m JOIN insider.conversations t ON t.id=m.conversation_id WHERE m.purged_at IS NULL AND (m.hidden_at<=p_now-interval '90 days' OR t.closed_at<=p_now-interval '90 days') LIMIT p_limit)x;
  ELSE
   FOR item IN SELECT m.* FROM insider.messages m JOIN insider.conversations t ON t.id=m.conversation_id WHERE m.purged_at IS NULL AND (m.hidden_at<=p_now-interval '90 days' OR t.closed_at<=p_now-interval '90 days') ORDER BY m.id LIMIT p_limit FOR UPDATE OF m SKIP LOCKED LOOP
    -- Lock order matches foreground operations; skip a busy conversation for a safe retry.
    PERFORM 1 FROM insider.conversations WHERE id=item.conversation_id FOR UPDATE SKIP LOCKED;IF NOT FOUND THEN CONTINUE;END IF;
    UPDATE insider.messages SET body='[removed]',participant_id=NULL,hidden_at=COALESCE(hidden_at,p_now),purged_at=p_now,version=version+1 WHERE id=item.id;
    IF item.depth=0 THEN UPDATE insider.conversations SET title='Removed discussion',closed_at=COALESCE(closed_at,p_now) WHERE id=item.conversation_id;END IF;
    UPDATE identity.insider_reports SET explanation=NULL,status=CASE WHEN status='pending' THEN 'actioned' ELSE status END,closed_at=COALESCE(closed_at,p_now) WHERE message_id=item.id;
    DELETE FROM identity.insider_receipts WHERE message_id=item.id;
    INSERT INTO identity.insider_actions(message_id,action,version) VALUES(item.id,'retention_purge',item.version+1);n:=n+1;
   END LOOP;
  END IF;
  SELECT count(*) INTO reports FROM(SELECT 1 FROM identity.insider_reports WHERE closed_at<=p_now-interval '90 days' LIMIT p_limit)x;
  SELECT count(*) INTO actions FROM(SELECT 1 FROM identity.insider_actions WHERE created_at<=p_now-interval '365 days' LIMIT p_limit)x;
  IF NOT p_dry_run THEN
   DELETE FROM identity.insider_reports WHERE id IN(SELECT id FROM identity.insider_reports WHERE closed_at<=p_now-interval '90 days' ORDER BY closed_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS reports=ROW_COUNT;
   DELETE FROM identity.insider_actions WHERE id IN(SELECT id FROM identity.insider_actions WHERE created_at<=p_now-interval '365 days' ORDER BY created_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS actions=ROW_COUNT;
  END IF;
  SELECT count(*) INTO stones FROM(SELECT m.id FROM insider.messages m WHERE m.purged_at<=p_now-interval '365 days' AND NOT EXISTS(SELECT 1 FROM insider.messages child WHERE child.parent_id=m.id) AND NOT EXISTS(SELECT 1 FROM identity.insider_reports r WHERE r.message_id=m.id) AND NOT EXISTS(SELECT 1 FROM identity.insider_actions a WHERE a.message_id=m.id) LIMIT p_limit)x;
  SELECT count(*) INTO participants FROM(SELECT a.id FROM identity.insider_participants a WHERE EXISTS(SELECT 1 FROM insider.conversations t WHERE t.id=a.conversation_id AND t.closed_at<=p_now-interval '365 days') AND NOT EXISTS(SELECT 1 FROM insider.messages m WHERE m.participant_id=a.id) LIMIT p_limit)x;
  IF NOT p_dry_run THEN
   DELETE FROM insider.messages WHERE id IN(SELECT m.id FROM insider.messages m WHERE m.purged_at<=p_now-interval '365 days' AND NOT EXISTS(SELECT 1 FROM insider.messages child WHERE child.parent_id=m.id) AND NOT EXISTS(SELECT 1 FROM identity.insider_reports r WHERE r.message_id=m.id) AND NOT EXISTS(SELECT 1 FROM identity.insider_actions a WHERE a.message_id=m.id) ORDER BY m.purged_at,m.id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS stones=ROW_COUNT;
   DELETE FROM identity.insider_participants WHERE id IN(SELECT a.id FROM identity.insider_participants a WHERE EXISTS(SELECT 1 FROM insider.conversations t WHERE t.id=a.conversation_id AND t.closed_at<=p_now-interval '365 days') AND NOT EXISTS(SELECT 1 FROM insider.messages m WHERE m.participant_id=a.id) ORDER BY a.id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS participants=ROW_COUNT;
   DELETE FROM insider.conversations WHERE id IN(SELECT t.id FROM insider.conversations t WHERE t.closed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM insider.messages m WHERE m.conversation_id=t.id) ORDER BY t.id LIMIT p_limit FOR UPDATE SKIP LOCKED);
  END IF;
 END IF;
 IF p_scope IN('all','receipts') THEN
  SELECT count(*) INTO receipts FROM(SELECT 1 FROM identity.insider_receipts WHERE expires_at<=p_now LIMIT p_limit)x;
  IF NOT p_dry_run THEN DELETE FROM identity.insider_receipts WHERE (account_id,request_id) IN(SELECT account_id,request_id FROM identity.insider_receipts WHERE expires_at<=p_now ORDER BY expires_at,account_id,request_id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS receipts=ROW_COUNT;END IF;
 END IF;
 RETURN jsonb_set(result,'{counts}',(result->'counts')||jsonb_build_object('redactedInsiderMessages',n,'expiredInsiderReports',reports,'expiredInsiderActions',actions,'removedInsiderTombstones',stones,'expiredInsiderReceipts',receipts,'removedInsiderParticipants',participants));
END;$$;
CREATE OR REPLACE FUNCTION insider.read(p_session uuid,p_view text,p_conversation uuid,p_category text,p_cursor uuid,p_limit integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;anchor insider.messages%ROWTYPE;root insider.messages%ROWTYPE;topic insider.conversations%ROWTYPE;items jsonb;next_id uuid;
BEGIN
 actor:=identity.insider_actor(p_session,false);
 IF p_view IS NULL OR p_view NOT IN('feed','mine','thread') OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 30 OR (p_category IS NOT NULL AND p_category NOT IN('culture','management','work_life','career_growth','employee_treatment','other')) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid page';END IF;
 IF p_view='thread' THEN
  SELECT * INTO topic FROM insider.conversations WHERE id=p_conversation;
  SELECT * INTO root FROM insider.messages WHERE id=p_conversation;
  IF topic.id IS NULL OR root.hidden_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Discussion unavailable';END IF;
 END IF;
 IF p_cursor IS NOT NULL THEN
  SELECT m.* INTO anchor FROM insider.messages m JOIN insider.conversations t ON t.id=m.conversation_id LEFT JOIN identity.insider_participants a ON a.id=m.participant_id
  WHERE m.id=p_cursor AND (p_view='thread' AND m.conversation_id=p_conversation AND m.depth>0 OR p_view='feed' AND m.depth=0 AND (p_category IS NULL OR t.category=p_category) OR p_view='mine' AND a.account_id=actor);
  IF anchor.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Cursor expired';END IF;
 END IF;
 WITH candidates AS (
 SELECT m.*,r.hidden_at IS NOT NULL AS thread_hidden,a.alias_number,a.account_id=actor AS own,CASE WHEN r.hidden_at IS NOT NULL THEN 'Unavailable discussion' ELSE t.title END AS title,t.category,t.closed_at FROM insider.messages m
 JOIN insider.conversations t ON t.id=m.conversation_id JOIN insider.messages r ON r.id=t.id LEFT JOIN identity.insider_participants a ON a.id=m.participant_id
 WHERE (p_view='mine' OR r.hidden_at IS NULL) AND
 ((p_view='feed' AND m.depth=0 AND t.closed_at IS NULL AND m.hidden_at IS NULL AND m.deleted_at IS NULL AND m.purged_at IS NULL AND (p_category IS NULL OR t.category=p_category)) OR
 (p_view='mine' AND a.account_id=actor AND m.deleted_at IS NULL AND m.purged_at IS NULL) OR (p_view='thread' AND m.conversation_id=p_conversation AND m.depth>0))
 AND (p_cursor IS NULL OR (p_view='thread' AND (m.created_at,m.id)>(anchor.created_at,anchor.id)) OR (p_view<>'thread' AND (m.created_at,m.id)<(anchor.created_at,anchor.id)))
 ORDER BY CASE WHEN p_view='thread' THEN m.created_at END ASC,CASE WHEN p_view='thread' THEN m.id END ASC,m.created_at DESC,m.id DESC LIMIT p_limit+1
 ), numbered AS (SELECT *,row_number() OVER() AS ordinal FROM candidates)
 SELECT COALESCE(jsonb_agg(insider.message_dto(ROW(id,conversation_id,participant_id,parent_id,depth,body,created_at,CASE WHEN thread_hidden THEN COALESCE(hidden_at,clock_timestamp()) ELSE hidden_at END,deleted_at,purged_at,version)::insider.messages,alias_number,COALESCE(own,false))||jsonb_build_object('title',title,'category',category,'closed',closed_at IS NOT NULL) ORDER BY ordinal) FILTER(WHERE ordinal<=p_limit),'[]'::jsonb),
 CASE WHEN count(*)>p_limit THEN (array_agg(id ORDER BY ordinal))[p_limit] ELSE NULL END INTO items,next_id FROM numbered;
 RETURN jsonb_build_object('items',items,'nextCursor',next_id,'canContribute',EXISTS(SELECT 1 FROM identity.account_profiles ap WHERE ap.account_id=actor),
 'canModerate',EXISTS(SELECT 1 FROM identity.moderator_memberships m WHERE m.account_id=actor AND m.enabled))||
 CASE WHEN p_view='thread' THEN jsonb_build_object('root',(SELECT insider.message_dto(root,a.alias_number,COALESCE(a.account_id=actor,false)) FROM (SELECT 1)x LEFT JOIN identity.insider_participants a ON a.id=root.participant_id),'title',topic.title,'category',topic.category,'closed',topic.closed_at IS NOT NULL) ELSE '{}'::jsonb END;
END;$$;
COMMIT;

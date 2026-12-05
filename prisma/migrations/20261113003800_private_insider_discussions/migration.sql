BEGIN;
CREATE SCHEMA insider;
REVOKE ALL ON SCHEMA insider FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA insider REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
CREATE TABLE insider.conversations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),title varchar(150) NOT NULL CHECK(length(btrim(title)) BETWEEN 1 AND 150),
 category varchar(24) NOT NULL CHECK(category IN('culture','management','work_life','career_growth','employee_treatment','other')),
 next_alias integer NOT NULL DEFAULT 1 CHECK(next_alias>0),created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),closed_at timestamptz(3)
);
CREATE INDEX insider_topics_idx ON insider.conversations(category,created_at DESC,id DESC);
CREATE TABLE identity.insider_participants (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),conversation_id uuid NOT NULL REFERENCES insider.conversations(id) ON DELETE CASCADE,
 account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,alias_number integer NOT NULL CHECK(alias_number>0),
 UNIQUE(conversation_id,account_id),UNIQUE(conversation_id,alias_number),UNIQUE(conversation_id,id)
);
CREATE INDEX insider_participant_account_idx ON identity.insider_participants(account_id);
CREATE TABLE insider.messages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),conversation_id uuid NOT NULL REFERENCES insider.conversations(id) ON DELETE RESTRICT,
 participant_id uuid REFERENCES identity.insider_participants(id) ON DELETE SET NULL,parent_id uuid,
 depth integer NOT NULL CHECK(depth BETWEEN 0 AND 3),body varchar(5000) NOT NULL CHECK(length(btrim(body)) BETWEEN 1 AND CASE WHEN depth=0 THEN 5000 ELSE 2000 END),
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),hidden_at timestamptz(3),deleted_at timestamptz(3),purged_at timestamptz(3),
 version integer NOT NULL DEFAULT 0 CHECK(version>=0),UNIQUE(conversation_id,id),
 FOREIGN KEY(conversation_id,participant_id) REFERENCES identity.insider_participants(conversation_id,id),
 FOREIGN KEY(conversation_id,parent_id) REFERENCES insider.messages(conversation_id,id) ON DELETE RESTRICT,
 CHECK((depth=0 AND parent_id IS NULL AND id=conversation_id) OR (depth>0 AND parent_id IS NOT NULL AND id<>conversation_id)),
 CHECK((deleted_at IS NULL OR purged_at IS NOT NULL) AND (purged_at IS NULL OR deleted_at IS NOT NULL OR hidden_at IS NOT NULL))
);
CREATE UNIQUE INDEX insider_one_root_idx ON insider.messages(conversation_id) WHERE depth=0;
CREATE INDEX insider_message_page_idx ON insider.messages(conversation_id,created_at,id);
CREATE INDEX insider_message_owner_idx ON insider.messages(participant_id,id);
CREATE INDEX insider_message_parent_idx ON insider.messages(parent_id);
CREATE INDEX insider_message_retention_idx ON insider.messages(purged_at,hidden_at,id);
CREATE TABLE identity.insider_receipts (
 account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,request_id uuid NOT NULL,payload_hash text NOT NULL,
 message_id uuid NOT NULL REFERENCES insider.messages(id) ON DELETE CASCADE,expires_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()+interval '24 hours',
 PRIMARY KEY(account_id,request_id)
);
CREATE INDEX insider_receipt_expiry_idx ON identity.insider_receipts(expires_at);
CREATE TABLE identity.insider_limits (
 account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,kind text NOT NULL CHECK(kind IN('create','reply','report')),
 started_at timestamptz(3) NOT NULL,count integer NOT NULL CHECK(count>0),PRIMARY KEY(account_id,kind)
);
CREATE TABLE identity.insider_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),account_id uuid REFERENCES identity.accounts(id) ON DELETE SET NULL,
 message_id uuid NOT NULL REFERENCES insider.messages(id) ON DELETE RESTRICT,
 reason varchar(32) NOT NULL CHECK(reason IN('harassment','hate_abuse','spam','privacy','impersonation','misinformation','other')),
 explanation varchar(1000),status varchar(16) NOT NULL DEFAULT 'pending' CHECK(status IN('pending','dismissed','actioned','deleted')),
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),closed_at timestamptz(3),CHECK((status='pending')=(closed_at IS NULL))
);
CREATE UNIQUE INDEX insider_active_report_idx ON identity.insider_reports(account_id,message_id) WHERE status='pending';
CREATE INDEX insider_reports_message_idx ON identity.insider_reports(message_id,created_at DESC,id DESC);
CREATE INDEX insider_reports_queue_idx ON identity.insider_reports(status,message_id);
CREATE INDEX insider_reports_expiry_idx ON identity.insider_reports(closed_at);
CREATE INDEX insider_reports_account_idx ON identity.insider_reports(account_id);
CREATE TABLE identity.insider_actions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),message_id uuid NOT NULL REFERENCES insider.messages(id) ON DELETE RESTRICT,
 actor_id uuid REFERENCES identity.accounts(id) ON DELETE SET NULL,action text NOT NULL CHECK(action IN('hide','restore','dismiss','author_delete','retention_purge')),
 version integer NOT NULL CHECK(version>0),created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX insider_actions_message_idx ON identity.insider_actions(message_id,created_at DESC,id DESC);
CREATE INDEX insider_actions_expiry_idx ON identity.insider_actions(created_at);
-- No runtime policies or direct table grants. Owner-only helpers are not application capabilities.
ALTER TABLE insider.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE insider.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.insider_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.insider_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.insider_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.insider_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.insider_actions ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION identity.insider_actor(p_session uuid,p_contribute boolean,p_moderator boolean DEFAULT false) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE actor uuid;expiry timestamptz;
BEGIN
 SELECT a.id,s.expires_at INTO actor,expiry FROM identity.accounts a JOIN identity.auth_sessions s ON s.user_id=a.id
 WHERE s.id=p_session AND a.email_verified FOR UPDATE OF a FOR SHARE OF s;
 IF actor IS NULL OR expiry<=clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Active confirmed session required';END IF;
 IF p_contribute AND NOT EXISTS(SELECT 1 FROM identity.account_profiles ap WHERE ap.account_id=actor) THEN RAISE EXCEPTION USING ERRCODE='UL428',MESSAGE='Onboarding required';END IF;
 IF p_moderator AND NOT EXISTS(SELECT 1 FROM identity.moderator_memberships m WHERE m.account_id=actor AND m.enabled) THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Moderator required';END IF;
 RETURN actor;
END;$$;
CREATE FUNCTION insider.message_dto(m insider.messages,n integer,own boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('id',m.id,'conversationId',m.conversation_id,'parentId',m.parent_id,'depth',m.depth,
 'body',CASE WHEN m.hidden_at IS NULL AND m.deleted_at IS NULL AND m.purged_at IS NULL THEN m.body ELSE NULL END,
 'alias',CASE WHEN m.hidden_at IS NULL AND m.deleted_at IS NULL AND m.purged_at IS NULL AND n IS NOT NULL THEN 'Contributor '||n ELSE NULL END,
 'age',CASE WHEN m.deleted_at IS NOT NULL OR m.hidden_at IS NOT NULL OR m.purged_at IS NOT NULL THEN NULL WHEN m.created_at>clock_timestamp()-interval '1 day' THEN 'Today' WHEN m.created_at>clock_timestamp()-interval '7 days' THEN 'This week' ELSE 'Earlier' END,
 'removed',m.hidden_at IS NOT NULL OR m.deleted_at IS NOT NULL OR m.purged_at IS NOT NULL,'isMine',own AND m.deleted_at IS NULL AND m.purged_at IS NULL);
$$;
CREATE FUNCTION insider.read(p_session uuid,p_view text,p_conversation uuid,p_category text,p_cursor uuid,p_limit integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;anchor insider.messages%ROWTYPE;root insider.messages%ROWTYPE;topic insider.conversations%ROWTYPE;items jsonb;next_id uuid;
BEGIN
 actor:=identity.insider_actor(p_session,false);
 IF p_view IS NULL OR p_view NOT IN('feed','mine','thread') OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 30 OR (p_category IS NOT NULL AND p_category NOT IN('culture','management','work_life','career_growth','employee_treatment','other')) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid page';END IF;
 IF p_view='thread' THEN
  SELECT * INTO topic FROM insider.conversations WHERE id=p_conversation;
  SELECT * INTO root FROM insider.messages WHERE id=p_conversation;
  IF topic.id IS NULL OR (root.hidden_at IS NOT NULL AND root.deleted_at IS NULL) THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Discussion unavailable';END IF;
 END IF;
 IF p_cursor IS NOT NULL THEN
  SELECT m.* INTO anchor FROM insider.messages m JOIN insider.conversations t ON t.id=m.conversation_id LEFT JOIN identity.insider_participants a ON a.id=m.participant_id
  WHERE m.id=p_cursor AND (p_view='thread' AND m.conversation_id=p_conversation AND m.depth>0 OR p_view='feed' AND m.depth=0 AND (p_category IS NULL OR t.category=p_category) OR p_view='mine' AND a.account_id=actor);
  IF anchor.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Cursor expired';END IF;
 END IF;
 WITH candidates AS (
 SELECT m.*,a.alias_number,a.account_id=actor AS own,t.title,t.category,t.closed_at FROM insider.messages m
 JOIN insider.conversations t ON t.id=m.conversation_id JOIN insider.messages r ON r.id=t.id LEFT JOIN identity.insider_participants a ON a.id=m.participant_id
 WHERE (r.hidden_at IS NULL OR r.deleted_at IS NOT NULL) AND
 ((p_view='feed' AND m.depth=0 AND t.closed_at IS NULL AND m.hidden_at IS NULL AND m.deleted_at IS NULL AND m.purged_at IS NULL AND (p_category IS NULL OR t.category=p_category)) OR
 (p_view='mine' AND a.account_id=actor AND m.deleted_at IS NULL AND m.purged_at IS NULL) OR (p_view='thread' AND m.conversation_id=p_conversation AND m.depth>0))
 AND (p_cursor IS NULL OR (p_view='thread' AND (m.created_at,m.id)>(anchor.created_at,anchor.id)) OR (p_view<>'thread' AND (m.created_at,m.id)<(anchor.created_at,anchor.id)))
 ORDER BY CASE WHEN p_view='thread' THEN m.created_at END ASC,CASE WHEN p_view='thread' THEN m.id END ASC,m.created_at DESC,m.id DESC LIMIT p_limit+1
 ), numbered AS (SELECT *,row_number() OVER() AS ordinal FROM candidates)
 SELECT COALESCE(jsonb_agg(insider.message_dto(ROW(id,conversation_id,participant_id,parent_id,depth,body,created_at,hidden_at,deleted_at,purged_at,version)::insider.messages,alias_number,COALESCE(own,false))||jsonb_build_object('title',title,'category',category,'closed',closed_at IS NOT NULL) ORDER BY ordinal) FILTER(WHERE ordinal<=p_limit),'[]'::jsonb),
 CASE WHEN count(*)>p_limit THEN (array_agg(id ORDER BY ordinal))[p_limit] ELSE NULL END INTO items,next_id FROM numbered;
 RETURN jsonb_build_object('items',items,'nextCursor',next_id,'canContribute',EXISTS(SELECT 1 FROM identity.account_profiles ap WHERE ap.account_id=actor),
 'canModerate',EXISTS(SELECT 1 FROM identity.moderator_memberships m WHERE m.account_id=actor AND m.enabled))||
 CASE WHEN p_view='thread' THEN jsonb_build_object('root',(SELECT insider.message_dto(root,a.alias_number,COALESCE(a.account_id=actor,false)) FROM (SELECT 1)x LEFT JOIN identity.insider_participants a ON a.id=root.participant_id),'title',topic.title,'category',topic.category,'closed',topic.closed_at IS NOT NULL) ELSE '{}'::jsonb END;
END;$$;
CREATE FUNCTION identity.insider_quota(p_actor uuid,p_kind text) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE q identity.insider_limits%ROWTYPE;instant timestamptz:=clock_timestamp();horizon interval:=CASE WHEN p_kind='report' THEN interval '1 hour' ELSE interval '1 minute' END;cap integer:=CASE p_kind WHEN 'create' THEN 5 WHEN 'reply' THEN 20 ELSE 10 END;
BEGIN
 SELECT * INTO q FROM identity.insider_limits WHERE account_id=p_actor AND kind=p_kind;
 IF q.started_at>instant-horizon AND q.count>=cap THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Slow down';END IF;
 INSERT INTO identity.insider_limits VALUES(p_actor,p_kind,instant,1) ON CONFLICT(account_id,kind) DO UPDATE SET started_at=CASE WHEN q.started_at>instant-horizon THEN q.started_at ELSE instant END,count=CASE WHEN q.started_at>instant-horizon THEN q.count+1 ELSE 1 END;
END;$$;
CREATE FUNCTION insider.mutate(p_session uuid,p_action text,p_target uuid,p_input jsonb,p_request uuid) RETURNS jsonb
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
  IF NOT identity.review_keys(p_input,ARRAY[]::text[]) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Empty deletion input required';END IF;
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
  IF NOT identity.review_keys(p_input,ARRAY['reason','explanation']) OR p_input->>'reason' IS NULL OR p_input->>'reason' NOT IN('harassment','hate_abuse','spam','privacy','impersonation','misinformation','other') OR length(p_input->>'explanation')>1000 OR (p_input->'explanation' IS NOT NULL AND p_input->'explanation'<>'null'::jsonb AND jsonb_typeof(p_input->'explanation')<>'string') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid report';END IF;
  IF EXISTS(SELECT 1 FROM identity.insider_reports WHERE account_id=actor AND message_id=entry.id AND status='pending') THEN RETURN jsonb_build_object('ok',true);END IF;
  PERFORM identity.insider_quota(actor,'report');
  INSERT INTO identity.insider_reports(account_id,message_id,reason,explanation) VALUES(actor,entry.id,p_input->>'reason',NULLIF(btrim(p_input->>'explanation'),''));
  RETURN jsonb_build_object('ok',true);
 END IF;
END;$$;
CREATE FUNCTION insider.review(p_session uuid,p_target uuid,p_cursor uuid,p_limit integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;entry insider.messages%ROWTYPE;anchor insider.messages%ROWTYPE;result jsonb;next_id uuid;
BEGIN
 actor:=identity.insider_actor(p_session,true,true);
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 30 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid review page';END IF;
 IF p_target IS NULL THEN
  IF p_cursor IS NOT NULL THEN SELECT * INTO anchor FROM insider.messages WHERE id=p_cursor;IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid cursor';END IF;END IF;
  WITH page AS(SELECT m.*,row_number() OVER(ORDER BY m.created_at DESC,m.id DESC) AS ordinal FROM insider.messages m WHERE
   (m.hidden_at IS NOT NULL AND m.deleted_at IS NULL AND m.purged_at IS NULL OR EXISTS(SELECT 1 FROM identity.insider_reports r WHERE r.message_id=m.id AND r.status='pending')) AND
   (p_cursor IS NULL OR (m.created_at,m.id)<(anchor.created_at,anchor.id)) ORDER BY m.created_at DESC,m.id DESC LIMIT p_limit+1)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'conversationId',conversation_id,'body',body,'hidden',hidden_at IS NOT NULL,'version',version) ORDER BY ordinal) FILTER(WHERE ordinal<=p_limit),'[]'::jsonb),CASE WHEN count(*)>p_limit THEN (array_agg(id ORDER BY ordinal))[p_limit] END INTO result,next_id FROM page;
  RETURN jsonb_build_object('items',result,'nextCursor',next_id);
 END IF;
 SELECT * INTO entry FROM insider.messages WHERE id=p_target;
 IF entry.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Contribution unavailable';END IF;
 RETURN jsonb_build_object('entry',jsonb_build_object('id',entry.id,'conversationId',entry.conversation_id,'body',entry.body,'hidden',entry.hidden_at IS NOT NULL,'removed',entry.deleted_at IS NOT NULL OR entry.purged_at IS NOT NULL,'version',entry.version),
 'context',(SELECT jsonb_build_object('title',t.title,'root',r.body,'parent',p.body) FROM insider.conversations t JOIN insider.messages r ON r.id=t.id LEFT JOIN insider.messages p ON p.id=entry.parent_id WHERE t.id=entry.conversation_id),
 'reports',COALESCE((SELECT jsonb_agg(x.item ORDER BY x.created_at DESC,x.id DESC) FROM(SELECT r.id,r.created_at,jsonb_build_object('id',r.id,'reason',r.reason,'explanation',r.explanation,'status',r.status) AS item FROM identity.insider_reports r WHERE r.message_id=p_target ORDER BY r.created_at DESC,r.id DESC LIMIT 30)x),'[]'::jsonb),
 'history',COALESCE((SELECT jsonb_agg(x.item ORDER BY x.created_at DESC,x.id DESC) FROM(SELECT a.id,a.created_at,jsonb_build_object('action',a.action,'version',a.version) AS item FROM identity.insider_actions a WHERE a.message_id=p_target ORDER BY a.created_at DESC,a.id DESC LIMIT 30)x),'[]'::jsonb));
END;$$;
CREATE FUNCTION insider.moderate(p_session uuid,p_target uuid,p_action text,p_version integer,p_report uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;entry insider.messages%ROWTYPE;topic uuid;instant timestamptz;
BEGIN
 actor:=identity.insider_actor(p_session,true,true);
 IF p_action IS NULL OR p_action NOT IN('hide','restore','dismiss') OR p_version IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid decision';END IF;
 SELECT conversation_id INTO topic FROM insider.messages WHERE id=p_target;PERFORM 1 FROM insider.conversations WHERE id=topic FOR UPDATE;
 SELECT * INTO entry FROM insider.messages WHERE id=p_target FOR UPDATE;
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
CREATE FUNCTION identity.insider_audit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE owner text:=(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database());
BEGIN
 IF current_user=owner THEN
  IF TG_OP='DELETE' AND session_user IN(owner,current_database()||'_retention') AND OLD.created_at<=clock_timestamp()-interval '365 days' THEN RETURN OLD;END IF;
  IF TG_OP='UPDATE' AND session_user IN(owner,current_database()||'_lifecycle') AND NEW.actor_id IS NULL AND (to_jsonb(NEW)-'actor_id')=(to_jsonb(OLD)-'actor_id') THEN RETURN NEW;END IF;
 END IF;
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Immutable Insider audit';
END;$$;
CREATE TRIGGER insider_audit_immutable BEFORE UPDATE OR DELETE ON identity.insider_actions FOR EACH ROW EXECUTE FUNCTION identity.insider_audit_guard();
CREATE TRIGGER insider_audit_no_truncate BEFORE TRUNCATE ON identity.insider_actions FOR EACH STATEMENT EXECUTE FUNCTION identity.insider_audit_guard();
-- Trigger is reached by BOTH interactive deletion and signed offline restore reconciliation.
CREATE FUNCTION identity.delete_insider_account() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE item insider.messages%ROWTYPE;instant timestamptz:=clock_timestamp();
BEGIN
 PERFORM 1 FROM insider.conversations t WHERE EXISTS(SELECT 1 FROM identity.insider_participants a WHERE a.conversation_id=t.id AND a.account_id=OLD.id) ORDER BY t.id FOR UPDATE;
 FOR item IN SELECT m.* FROM insider.messages m JOIN identity.insider_participants a ON a.id=m.participant_id WHERE a.account_id=OLD.id ORDER BY m.id FOR UPDATE OF m LOOP
  UPDATE insider.messages SET body='[removed]',participant_id=NULL,deleted_at=instant,purged_at=COALESCE(purged_at,instant),version=version+1 WHERE id=item.id;
  IF item.depth=0 THEN UPDATE insider.conversations SET title='Removed discussion',closed_at=COALESCE(closed_at,instant) WHERE id=item.conversation_id;END IF;
  UPDATE identity.insider_reports SET explanation=NULL,status=CASE WHEN status='pending' THEN 'deleted' ELSE status END,closed_at=COALESCE(closed_at,instant) WHERE message_id=item.id;
  DELETE FROM identity.insider_receipts WHERE message_id=item.id;
  INSERT INTO identity.insider_actions(message_id,action,version) VALUES(item.id,'author_delete',item.version+1);
 END LOOP;
 UPDATE identity.insider_reports SET account_id=NULL,explanation=NULL WHERE account_id=OLD.id;
 UPDATE identity.insider_actions SET actor_id=NULL WHERE actor_id=OLD.id;
 RETURN OLD;
END;$$;
CREATE TRIGGER delete_insider_account BEFORE DELETE ON identity.accounts FOR EACH ROW EXECUTE FUNCTION identity.delete_insider_account();
ALTER FUNCTION identity.retention_batch(integer,boolean,timestamptz,text) RENAME TO retention_before_insider;
CREATE FUNCTION identity.retention_batch(p_limit integer,p_dry_run boolean,p_now timestamptz,p_scope text) RETURNS jsonb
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
  SELECT count(*) INTO participants FROM(SELECT a.id FROM identity.insider_participants a WHERE NOT EXISTS(SELECT 1 FROM insider.messages m WHERE m.participant_id=a.id) LIMIT p_limit)x;
  IF NOT p_dry_run THEN
   DELETE FROM insider.messages WHERE id IN(SELECT m.id FROM insider.messages m WHERE m.purged_at<=p_now-interval '365 days' AND NOT EXISTS(SELECT 1 FROM insider.messages child WHERE child.parent_id=m.id) AND NOT EXISTS(SELECT 1 FROM identity.insider_reports r WHERE r.message_id=m.id) AND NOT EXISTS(SELECT 1 FROM identity.insider_actions a WHERE a.message_id=m.id) ORDER BY m.purged_at,m.id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS stones=ROW_COUNT;
   DELETE FROM identity.insider_participants WHERE id IN(SELECT a.id FROM identity.insider_participants a WHERE NOT EXISTS(SELECT 1 FROM insider.messages m WHERE m.participant_id=a.id) ORDER BY a.id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS participants=ROW_COUNT;
   DELETE FROM insider.conversations WHERE id IN(SELECT t.id FROM insider.conversations t WHERE t.closed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM insider.messages m WHERE m.conversation_id=t.id) ORDER BY t.id LIMIT p_limit FOR UPDATE SKIP LOCKED);
  END IF;
 END IF;
 IF p_scope IN('all','receipts') THEN
  SELECT count(*) INTO receipts FROM(SELECT 1 FROM identity.insider_receipts WHERE expires_at<=p_now LIMIT p_limit)x;
  IF NOT p_dry_run THEN DELETE FROM identity.insider_receipts WHERE (account_id,request_id) IN(SELECT account_id,request_id FROM identity.insider_receipts WHERE expires_at<=p_now ORDER BY expires_at,account_id,request_id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS receipts=ROW_COUNT;END IF;
 END IF;
 RETURN jsonb_set(result,'{counts}',(result->'counts')||jsonb_build_object('redactedInsiderMessages',n,'expiredInsiderReports',reports,'expiredInsiderActions',actions,'removedInsiderTombstones',stones,'expiredInsiderReceipts',receipts,'removedInsiderParticipants',participants));
END;$$;
REVOKE ALL ON ALL TABLES IN SCHEMA insider FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA insider FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.insider_actor(uuid,boolean,boolean),identity.insider_quota(uuid,text),identity.insider_audit_guard(),identity.delete_insider_account(),identity.retention_before_insider(integer,boolean,timestamptz,text),identity.retention_batch(integer,boolean,timestamptz,text) FROM PUBLIC;
REVOKE ALL ON identity.insider_participants,identity.insider_receipts,identity.insider_limits,identity.insider_reports,identity.insider_actions FROM PUBLIC;
COMMIT;

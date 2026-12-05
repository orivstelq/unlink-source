BEGIN;
CREATE TABLE identity.community_operators (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),account_id uuid UNIQUE REFERENCES identity.accounts(id) ON DELETE SET NULL,
 enabled boolean NOT NULL DEFAULT false,created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),revoked_at timestamptz(3),
 window_started_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),attempt_count integer NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 5),
 CHECK(NOT enabled OR account_id IS NOT NULL)
);
CREATE INDEX community_operators_expiry_idx ON identity.community_operators(revoked_at,id);
CREATE TABLE identity.room_proposals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),data jsonb NOT NULL CHECK(jsonb_typeof(data)='object' AND octet_length(data::text)<=12000),
 state varchar(16) NOT NULL DEFAULT 'draft' CHECK(state IN('draft','pending','approved','active','paused','retired')),
 version integer NOT NULL DEFAULT 0 CHECK(version>=0),
 proposed_by uuid REFERENCES identity.community_operators(id) ON DELETE SET NULL,
 approved_by uuid REFERENCES identity.community_operators(id) ON DELETE SET NULL,
 coverage_by uuid REFERENCES identity.community_operators(id) ON DELETE SET NULL,
 approved_at timestamptz(3),coverage_at timestamptz(3),
 gates jsonb NOT NULL DEFAULT '{}'::jsonb,
 room_id uuid UNIQUE REFERENCES community.rooms(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),redacted_at timestamptz(3),
 CHECK(room_id IS NULL OR room_id<>ALL(ARRAY['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004']::uuid[]))
);
CREATE UNIQUE INDEX room_proposals_slug_key ON identity.room_proposals((data->>'slug'));
CREATE UNIQUE INDEX room_proposals_name_key ON identity.room_proposals(lower(data->>'name'));
CREATE INDEX room_proposals_queue_idx ON identity.room_proposals(state,created_at DESC,id DESC);
CREATE TABLE identity.room_activation_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),proposal_id uuid REFERENCES identity.room_proposals(id) ON DELETE SET NULL,
 operator_id uuid REFERENCES identity.community_operators(id) ON DELETE SET NULL,
 action varchar(32) NOT NULL,from_state varchar(16),to_state varchar(16),version integer NOT NULL,
 reason varchar(32) NOT NULL CHECK(reason IN('review_complete','scope_change','duplicate','coverage_unavailable','policy','withdrawn','access_change','expired')),
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX room_activation_events_proposal_idx ON identity.room_activation_events(proposal_id,created_at DESC,id DESC);
CREATE INDEX room_activation_events_expiry_idx ON identity.room_activation_events(created_at,id);
CREATE TABLE identity.room_activation_receipts (
 account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,
 request_id uuid NOT NULL,proposal_id uuid NOT NULL REFERENCES identity.room_proposals(id) ON DELETE CASCADE,
 digest text NOT NULL CHECK(length(digest)=64),created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(account_id,request_id)
);
CREATE INDEX room_activation_receipts_expiry_idx ON identity.room_activation_receipts(created_at,account_id,request_id);
ALTER TABLE community.rooms ADD COLUMN rules varchar(2000);
ALTER TABLE identity.community_operators ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.room_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.room_activation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.room_activation_receipts ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION identity.protect_room_event() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.operator_id IS NULL AND (to_jsonb(NEW)-'operator_id')=(to_jsonb(OLD)-'operator_id') THEN RETURN NEW;END IF;
 IF TG_OP='DELETE' AND current_user=(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) AND current_setting('unlinked.activation_retention',true)='on' AND OLD.created_at<=clock_timestamp()-interval '365 days' THEN RETURN OLD;END IF;
 RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Activation history is immutable';
END;$$;
CREATE TRIGGER room_activation_immutable BEFORE UPDATE OR DELETE ON identity.room_activation_events FOR EACH ROW EXECUTE FUNCTION identity.protect_room_event();
CREATE TRIGGER room_activation_no_truncate BEFORE TRUNCATE ON identity.room_activation_events FOR EACH STATEMENT EXECUTE FUNCTION identity.protect_room_event();

CREATE FUNCTION identity.release_room_coverage(p_operator uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE item identity.room_proposals%ROWTYPE;next_state text;
BEGIN
 PERFORM pg_advisory_xact_lock(1936617316,1701208401);
 FOR item IN SELECT * FROM identity.room_proposals WHERE coverage_by=p_operator ORDER BY id FOR UPDATE LOOP
  next_state:=CASE WHEN item.state='active' THEN 'paused' ELSE item.state END;
  UPDATE identity.room_proposals SET coverage_by=NULL,coverage_at=NULL,state=next_state,version=version+1,updated_at=clock_timestamp() WHERE id=item.id;
  IF item.state='active' THEN UPDATE community.rooms SET is_open=false,updated_at=clock_timestamp() WHERE id=item.room_id;END IF;
  INSERT INTO identity.room_activation_events(proposal_id,action,from_state,to_state,version,reason) VALUES(item.id,'coverage_lost',item.state,next_state,item.version+1,'coverage_unavailable');
 END LOOP;
END;$$;
CREATE FUNCTION identity.unlink_community_operator() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.account_id IS NULL THEN NEW.enabled:=false;NEW.attempt_count:=0;END IF;
 IF NOT NEW.enabled AND (OLD.enabled OR OLD.account_id IS NOT NULL AND NEW.account_id IS NULL) THEN
  NEW.revoked_at:=clock_timestamp();PERFORM identity.release_room_coverage(OLD.id);
 END IF;
 RETURN NEW;
END;$$;
CREATE TRIGGER community_operator_unlink BEFORE UPDATE ON identity.community_operators FOR EACH ROW EXECUTE FUNCTION identity.unlink_community_operator();
CREATE FUNCTION identity.moderation_coverage_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE operator uuid;
BEGIN
 IF TG_OP='DELETE' OR NOT NEW.enabled THEN
  SELECT id INTO operator FROM identity.community_operators WHERE account_id=OLD.account_id;
  IF operator IS NOT NULL THEN PERFORM identity.release_room_coverage(operator);END IF;
 END IF;
 RETURN NULL;
END;$$;
CREATE TRIGGER moderation_coverage_guard AFTER UPDATE OR DELETE ON identity.moderator_memberships FOR EACH ROW EXECUTE FUNCTION identity.moderation_coverage_changed();

CREATE FUNCTION identity.set_community_operator(p_profile uuid,p_enabled boolean,p_reference text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;operator uuid;
BEGIN
 IF session_user<>(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) OR p_enabled IS NULL OR p_reference IS NULL OR p_reference !~ '^[A-Z0-9][A-Z0-9-]{2,63}$' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Authorized owner assignment required';END IF;
 SELECT a.id INTO actor FROM identity.accounts a JOIN identity.account_profiles ap ON ap.account_id=a.id WHERE ap.profile_id=p_profile AND a.email_verified FOR UPDATE OF a;
 IF actor IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Confirmed onboarded account required';END IF;
 PERFORM pg_advisory_xact_lock(1936617316,1701208401);
 INSERT INTO identity.community_operators(account_id,enabled,revoked_at) VALUES(actor,p_enabled,CASE WHEN NOT p_enabled THEN clock_timestamp() END)
 ON CONFLICT(account_id) DO UPDATE SET enabled=EXCLUDED.enabled,revoked_at=EXCLUDED.revoked_at RETURNING id INTO operator;
 -- The ticket is validated but not copied into free-text audit data. It is retained by the human authorization process.
 INSERT INTO identity.room_activation_events(operator_id,action,version,reason) VALUES(operator,CASE WHEN p_enabled THEN 'access_granted' ELSE 'access_revoked' END,0,'access_change');
END;$$;
CREATE FUNCTION identity.community_operator_actor(p_session uuid,p_fresh boolean) RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE operator uuid;expiry timestamptz;created timestamptz;
BEGIN
 SELECT o.id,s.expires_at,s.created_at INTO operator,expiry,created FROM identity.accounts a JOIN identity.auth_sessions s ON s.user_id=a.id JOIN identity.community_operators o ON o.account_id=a.id
 WHERE s.id=p_session AND a.email_verified AND o.enabled FOR UPDATE OF a FOR SHARE OF s,o;
 IF operator IS NULL OR expiry<=clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Authorized individual community operator required';END IF;
 IF p_fresh AND created<clock_timestamp()-interval '15 minutes' THEN RAISE EXCEPTION USING ERRCODE='UL412',MESSAGE='Fresh sign-in required';END IF;
 RETURN operator;
END;$$;
CREATE FUNCTION identity.validate_room_proposal(p_data jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE field_ids uuid[];field jsonb;item text;
BEGIN
 IF NOT identity.review_keys(p_data,ARRAY['name','slug','purpose','rules','coverage','fieldIds']) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid proposal fields';END IF;
 FOREACH item IN ARRAY ARRAY['name','slug','purpose','rules','coverage'] LOOP
  IF jsonb_typeof(p_data->item) IS DISTINCT FROM 'string' OR p_data->>item<>btrim(p_data->>item) OR translate(p_data->>item,E'\n\r\t','') ~ '[[:cntrl:]]' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Use bounded plain proposal text';END IF;
 END LOOP;
 IF length(p_data->>'name') NOT BETWEEN 3 AND 80 OR length(p_data->>'slug') NOT BETWEEN 3 AND 40 OR p_data->>'slug' !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR length(p_data->>'purpose') NOT BETWEEN 10 AND 255 OR length(p_data->>'rules') NOT BETWEEN 10 AND 2000 OR length(p_data->>'coverage') NOT BETWEEN 10 AND 500 OR jsonb_typeof(p_data->'fieldIds') IS DISTINCT FROM 'array' OR jsonb_array_length(p_data->'fieldIds') NOT BETWEEN 1 AND 30 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid proposal limits';END IF;
 FOR field IN SELECT * FROM jsonb_array_elements(p_data->'fieldIds') LOOP
  IF jsonb_typeof(field) IS DISTINCT FROM 'string' OR (field#>>'{}') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid field identifier';END IF;
 END LOOP;
 SELECT array_agg(value::uuid ORDER BY value::uuid) INTO field_ids FROM jsonb_array_elements_text(p_data->'fieldIds');
 IF cardinality(field_ids)<>(SELECT count(DISTINCT id) FROM unnest(field_ids) id) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Duplicate field selection';END IF;
 PERFORM f.id FROM community.fields f WHERE f.id=ANY(field_ids) ORDER BY f.id FOR SHARE;
 IF cardinality(field_ids)<>(SELECT count(*) FROM community.fields WHERE id=ANY(field_ids) AND status='active') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Active fields required';END IF;
END;$$;
CREATE FUNCTION community.room_operator_attempt(p_session uuid) RETURNS TABLE(credential_id uuid,credential_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE operator uuid;
BEGIN
 operator:=identity.community_operator_actor(p_session,true);
 IF EXISTS(SELECT 1 FROM identity.community_operators WHERE id=operator AND window_started_at>clock_timestamp()-interval '1 minute' AND attempt_count>=5) THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Operator reauthentication limit';END IF;
 UPDATE identity.community_operators SET attempt_count=CASE WHEN window_started_at>clock_timestamp()-interval '1 minute' THEN attempt_count+1 ELSE 1 END,window_started_at=CASE WHEN window_started_at>clock_timestamp()-interval '1 minute' THEN window_started_at ELSE clock_timestamp() END WHERE id=operator;
 RETURN QUERY SELECT c.id,c.credential_version FROM identity.auth_credentials c JOIN identity.auth_sessions s ON s.user_id=c.user_id WHERE s.id=p_session AND c.provider_id='credential' FOR SHARE OF c;
END;$$;
CREATE FUNCTION community.room_operator_read(p_session uuid,p_id uuid,p_state text,p_before timestamptz,p_before_id uuid,p_limit integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;result jsonb;
BEGIN
 actor:=identity.community_operator_actor(p_session,false);
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 51 OR (p_before IS NULL)<>(p_before_id IS NULL) OR p_state IS NULL OR p_state NOT IN('all','draft','pending','approved','active','paused','retired') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid proposal page';END IF;
 IF p_id IS NULL THEN
  SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p."createdAt" DESC,p.id DESC),'[]') INTO result FROM(SELECT id,data->>'name' AS name,data->>'slug' AS slug,state,version,created_at AS "createdAt" FROM identity.room_proposals WHERE (p_state='all' OR state=p_state) AND (p_before IS NULL OR (created_at,id)<(p_before,p_before_id)) ORDER BY created_at DESC,id DESC LIMIT p_limit)p;
  RETURN jsonb_build_object('items',result);
 END IF;
 SELECT jsonb_build_object('id',p.id,'data',p.data,'state',p.state,'version',p.version,'createdAt',p.created_at,'updatedAt',p.updated_at,'roomId',p.room_id,'proposedByMe',p.proposed_by=actor,
 'approvalValid',p.approved_at>clock_timestamp()-interval '30 days' AND EXISTS(SELECT 1 FROM identity.community_operators o WHERE o.id=p.approved_by AND o.enabled AND o.account_id IS NOT NULL),
 'coverageAccepted',EXISTS(SELECT 1 FROM identity.community_operators o JOIN identity.moderator_memberships m ON m.account_id=o.account_id AND m.enabled WHERE o.id=p.coverage_by AND o.enabled),
 'canAcceptCoverage',EXISTS(SELECT 1 FROM identity.community_operators o JOIN identity.moderator_memberships m ON m.account_id=o.account_id AND m.enabled WHERE o.id=actor),
 'gates',p.gates,'history',(SELECT COALESCE(jsonb_agg(to_jsonb(h) ORDER BY h."createdAt" DESC,h.id DESC),'[]') FROM(SELECT e.id,e.action,e.from_state AS "fromState",e.to_state AS "toState",e.version,e.reason,e.created_at AS "createdAt",pr.username AS operator FROM identity.room_activation_events e LEFT JOIN identity.community_operators o ON o.id=e.operator_id LEFT JOIN identity.account_profiles ap ON ap.account_id=o.account_id LEFT JOIN community.profiles pr ON pr.id=ap.profile_id WHERE e.proposal_id=p.id ORDER BY e.created_at DESC,e.id DESC LIMIT 50)h)) INTO result FROM identity.room_proposals p WHERE p.id=p_id;
 IF result IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Proposal unavailable';END IF;
 RETURN result;
END;$$;
CREATE FUNCTION community.room_operator_command(p_session uuid,p_credential uuid,p_credential_version integer,p_action text,p_input jsonb,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;account uuid;proposal identity.room_proposals%ROWTYPE;receipt identity.room_activation_receipts%ROWTYPE;digest text;target uuid;next_state text;previous text;wanted integer;field_ids uuid[];reason text;room uuid;
BEGIN
 actor:=identity.community_operator_actor(p_session,true);
 PERFORM 1 FROM identity.auth_credentials c JOIN identity.auth_sessions s ON s.user_id=c.user_id WHERE s.id=p_session AND c.id=p_credential AND c.provider_id='credential' AND c.credential_version=p_credential_version FOR SHARE OF c;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Credentials changed';END IF;
 IF p_request IS NULL OR p_action IS NULL OR p_action NOT IN('create','edit','submit','approve','reject','accept_coverage','activate','pause','withdraw','retire') OR jsonb_typeof(p_input) IS DISTINCT FROM 'object' OR octet_length(p_input::text)>14000 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid activation command';END IF;
 IF NOT identity.review_keys(p_input,ARRAY['id','version','data','gates','confirmation','reason']) OR jsonb_typeof(p_input->'version') IS DISTINCT FROM 'number' OR (p_input->>'version') !~ '^[0-9]{1,10}$' OR (p_input->>'version')::bigint>2147483645 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid command fields';END IF;
 reason:=p_input->>'reason';IF reason IS NULL OR reason NOT IN('review_complete','scope_change','duplicate','coverage_unavailable','policy','withdrawn') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Use a coded decision reason';END IF;
 account:=(SELECT account_id FROM identity.community_operators WHERE id=actor);
 PERFORM pg_advisory_xact_lock(1936617316,1701208401);
 digest:=encode(sha256(convert_to(jsonb_build_array(actor,p_action,p_input)::text,'UTF8')),'hex');
 SELECT * INTO receipt FROM identity.room_activation_receipts WHERE account_id=account AND request_id=p_request AND created_at>clock_timestamp()-interval '24 hours';
 IF FOUND THEN IF receipt.digest<>digest THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Retry payload changed';END IF;RETURN jsonb_build_object('record',community.room_operator_read(p_session,receipt.proposal_id,'all',NULL,NULL,1),'replayed',true);END IF;
 IF p_action='create' THEN
  IF p_input->'id'<>'null'::jsonb OR (p_input->>'version')::integer<>0 OR p_input->'gates'<>'null'::jsonb OR p_input->'confirmation'<>'null'::jsonb THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid initial proposal';END IF;
  PERFORM identity.validate_room_proposal(p_input->'data');
  LOCK TABLE community.rooms IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS(SELECT 1 FROM community.rooms WHERE slug=p_input->'data'->>'slug' OR lower(name)=lower(p_input->'data'->>'name')) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Existing Room collision';END IF;
  INSERT INTO identity.room_proposals(data,proposed_by) VALUES(p_input->'data',actor) RETURNING * INTO proposal;
  previous:=NULL;next_state:='draft';
 ELSE
  IF jsonb_typeof(p_input->'id') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Proposal ID required';END IF;
  target:=(p_input->>'id')::uuid;SELECT * INTO proposal FROM identity.room_proposals WHERE id=target FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Proposal unavailable';END IF;
  IF proposal.version<>(p_input->>'version')::integer OR proposal.state='retired' OR proposal.redacted_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Proposal changed or retired';END IF;
  IF p_action<>'edit' AND p_input->'data'<>'null'::jsonb OR p_action<>'approve' AND p_input->'gates'<>'null'::jsonb OR p_action NOT IN('approve','activate') AND p_input->'confirmation'<>'null'::jsonb THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unexpected authority fields';END IF;
  previous:=proposal.state;next_state:=previous;
  IF p_action='edit' AND proposal.state='draft' AND proposal.room_id IS NULL THEN
   PERFORM identity.validate_room_proposal(p_input->'data');IF p_input->'data'->>'slug'<>proposal.data->>'slug' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Slug is stable';END IF;
   LOCK TABLE community.rooms IN SHARE ROW EXCLUSIVE MODE;
   IF EXISTS(SELECT 1 FROM community.rooms WHERE slug=p_input->'data'->>'slug' OR lower(name)=lower(p_input->'data'->>'name')) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Room collision';END IF;
   proposal.data:=p_input->'data';
  ELSIF p_action='submit' AND proposal.state IN('draft','paused') THEN
   PERFORM identity.validate_room_proposal(proposal.data);next_state:='pending';proposal.approved_by:=NULL;proposal.approved_at:=NULL;proposal.coverage_by:=NULL;proposal.coverage_at:=NULL;proposal.gates:='{}';
  ELSIF p_action='reject' AND proposal.state='pending' AND proposal.room_id IS NULL THEN next_state:='draft';
  ELSIF p_action='approve' AND proposal.state='pending' THEN
   IF proposal.proposed_by=actor OR p_input->>'confirmation' IS DISTINCT FROM 'APPROVE' OR NOT identity.review_keys(p_input->'gates',ARRAY['scope','rules','duplicates','reporting']) OR p_input->'gates'<>jsonb_build_object('scope',true,'rules',true,'duplicates',true,'reporting',true) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Independent explicit human review required';END IF;
   PERFORM identity.validate_room_proposal(proposal.data);next_state:='approved';proposal.approved_by:=actor;proposal.approved_at:=clock_timestamp();proposal.gates:=p_input->'gates';
  ELSIF p_action='accept_coverage' AND proposal.state IN('approved','paused') THEN
   IF NOT EXISTS(SELECT 1 FROM identity.moderator_memberships m WHERE m.account_id=account AND m.enabled) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Existing moderator authorization required';END IF;
   proposal.coverage_by:=actor;proposal.coverage_at:=clock_timestamp();
  ELSIF p_action='activate' AND proposal.state IN('approved','paused') THEN
   IF p_input->>'confirmation' IS DISTINCT FROM 'ACTIVATE' OR proposal.approved_at IS NULL OR proposal.approved_at<=clock_timestamp()-interval '30 days' OR NOT EXISTS(SELECT 1 FROM identity.community_operators WHERE id=proposal.approved_by AND enabled AND account_id IS NOT NULL) OR NOT EXISTS(SELECT 1 FROM identity.community_operators o JOIN identity.moderator_memberships m ON m.account_id=o.account_id AND m.enabled WHERE o.id=proposal.coverage_by AND o.enabled) OR proposal.gates<>jsonb_build_object('scope',true,'rules',true,'duplicates',true,'reporting',true) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current human approval and moderation coverage required';END IF;
   IF NOT has_function_privilege(current_database()||'_safety','community.report_post(uuid,uuid,text,text)','EXECUTE') OR NOT has_function_privilege(current_database()||'_moderation','community.moderate_post(uuid,uuid,text,integer,uuid)','EXECUTE') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Reporting and moderation execution must be configured';END IF;
   PERFORM identity.validate_room_proposal(proposal.data);
   LOCK TABLE community.rooms IN SHARE ROW EXCLUSIVE MODE;
   room:=proposal.room_id;
   IF room IS NULL THEN
    IF EXISTS(SELECT 1 FROM community.rooms WHERE slug=proposal.data->>'slug' OR lower(name)=lower(proposal.data->>'name')) THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Room collision';END IF;
    INSERT INTO community.rooms(slug,name,description,rules,is_open,is_shared) VALUES(proposal.data->>'slug',proposal.data->>'name',proposal.data->>'purpose',proposal.data->>'rules',false,false) RETURNING id INTO room;
    INSERT INTO community.room_fields(room_id,field_id) SELECT room,value::uuid FROM jsonb_array_elements_text(proposal.data->'fieldIds');proposal.room_id:=room;
   END IF;
   UPDATE community.rooms SET is_open=true,updated_at=clock_timestamp() WHERE id=room;next_state:='active';
  ELSIF p_action='pause' AND proposal.state='active' THEN next_state:='paused';
  ELSIF p_action='withdraw' AND proposal.state='approved' THEN next_state:=CASE WHEN proposal.room_id IS NULL THEN 'draft' ELSE 'paused' END;proposal.approved_by:=NULL;proposal.approved_at:=NULL;proposal.coverage_by:=NULL;proposal.coverage_at:=NULL;proposal.gates:='{}';
  ELSIF p_action='retire' THEN next_state:='retired';proposal.coverage_by:=NULL;proposal.coverage_at:=NULL;
  ELSE RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Invalid lifecycle transition';END IF;
  IF next_state IN('paused','retired') AND proposal.room_id IS NOT NULL THEN UPDATE community.rooms SET is_open=false,updated_at=clock_timestamp() WHERE id=proposal.room_id;END IF;
  UPDATE identity.room_proposals SET data=proposal.data,state=next_state,version=version+1,approved_by=proposal.approved_by,approved_at=proposal.approved_at,coverage_by=proposal.coverage_by,coverage_at=proposal.coverage_at,gates=proposal.gates,room_id=proposal.room_id,updated_at=clock_timestamp() WHERE id=proposal.id RETURNING * INTO proposal;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM identity.auth_sessions WHERE id=p_session AND expires_at>clock_timestamp()) THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='Session expired';END IF;
 INSERT INTO identity.room_activation_events(proposal_id,operator_id,action,from_state,to_state,version,reason) VALUES(proposal.id,actor,p_action,previous,next_state,proposal.version,reason);
 INSERT INTO identity.room_activation_receipts(account_id,request_id,proposal_id,digest) VALUES(account,p_request,proposal.id,digest);
 RETURN jsonb_build_object('record',community.room_operator_read(p_session,proposal.id,'all',NULL,NULL,1),'replayed',false);
END;$$;
CREATE FUNCTION identity.room_activation_cleanup(p_limit integer,p_dry boolean,p_now timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE receipts integer;events integer;proposals integer;operators integer;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 OR p_dry IS NULL OR p_now IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid cleanup bounds';END IF;
 IF p_dry THEN
  SELECT count(*) INTO receipts FROM(SELECT 1 FROM identity.room_activation_receipts WHERE created_at<=p_now-interval '24 hours' LIMIT p_limit)x;
  SELECT count(*) INTO events FROM(SELECT 1 FROM identity.room_activation_events WHERE created_at<=p_now-interval '365 days' LIMIT p_limit)x;
  SELECT count(*) INTO proposals FROM(SELECT 1 FROM identity.room_proposals WHERE (state='retired' OR room_id IS NULL) AND redacted_at IS NULL AND updated_at<=p_now-interval '365 days' LIMIT p_limit)x;
  SELECT count(*) INTO operators FROM(SELECT 1 FROM identity.community_operators WHERE NOT enabled AND revoked_at<=p_now-interval '365 days' LIMIT p_limit)x;
 ELSE
  DELETE FROM identity.room_activation_receipts WHERE (account_id,request_id) IN(SELECT account_id,request_id FROM identity.room_activation_receipts WHERE created_at<=p_now-interval '24 hours' ORDER BY created_at,account_id,request_id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS receipts=ROW_COUNT;
  PERFORM set_config('unlinked.activation_retention','on',true);
  DELETE FROM identity.room_activation_events WHERE id IN(SELECT id FROM identity.room_activation_events WHERE created_at<=p_now-interval '365 days' ORDER BY created_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS events=ROW_COUNT;
  PERFORM set_config('unlinked.activation_retention','off',true);
  UPDATE identity.room_proposals SET state='retired',data=jsonb_build_object('slug',data->>'slug','name','Retired proposal '||id,'purpose','[removed]','rules','[removed]','coverage','[removed]','fieldIds','[]'::jsonb),proposed_by=NULL,approved_by=NULL,coverage_by=NULL,approved_at=NULL,coverage_at=NULL,gates='{}',redacted_at=p_now,updated_at=p_now,version=version+1 WHERE id IN(SELECT id FROM identity.room_proposals WHERE (state='retired' OR room_id IS NULL) AND redacted_at IS NULL AND updated_at<=p_now-interval '365 days' ORDER BY updated_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS proposals=ROW_COUNT;
  DELETE FROM identity.community_operators WHERE id IN(SELECT id FROM identity.community_operators WHERE NOT enabled AND revoked_at<=p_now-interval '365 days' ORDER BY revoked_at,id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS operators=ROW_COUNT;
 END IF;
 RETURN jsonb_build_object('expiredRoomActivationReceipts',receipts,'expiredRoomActivationEvents',events,'redactedRoomProposals',proposals,'expiredCommunityOperators',operators);
END;$$;
ALTER FUNCTION identity.retention_batch(integer,boolean,timestamptz,text) RENAME TO retention_before_room_activation;
CREATE FUNCTION identity.retention_batch(p_limit integer,p_dry_run boolean,p_now timestamptz,p_scope text) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 result:=identity.retention_before_room_activation(p_limit,p_dry_run,p_now,p_scope);
 IF result->>'status'='completed' AND p_scope IN('all','community') THEN result:=jsonb_set(result,'{counts}',(result->'counts')||identity.room_activation_cleanup(p_limit,p_dry_run,p_now));END IF;
 RETURN result;
END;$$;
REVOKE ALL ON FUNCTION identity.room_activation_cleanup(integer,boolean,timestamptz),identity.retention_before_room_activation(integer,boolean,timestamptz,text),identity.retention_batch(integer,boolean,timestamptz,text) FROM PUBLIC;
REVOKE ALL ON identity.community_operators,identity.room_proposals,identity.room_activation_events,identity.room_activation_receipts FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.protect_room_event(),identity.release_room_coverage(uuid),identity.unlink_community_operator(),identity.moderation_coverage_changed(),identity.set_community_operator(uuid,boolean,text),identity.community_operator_actor(uuid,boolean),identity.validate_room_proposal(jsonb),community.room_operator_attempt(uuid),community.room_operator_read(uuid,uuid,text,timestamptz,uuid,integer),community.room_operator_command(uuid,uuid,integer,text,jsonb,uuid) FROM PUBLIC;
COMMIT;

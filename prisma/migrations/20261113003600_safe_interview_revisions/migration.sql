BEGIN;
ALTER TABLE community.interview_experiences ADD COLUMN version integer NOT NULL DEFAULT 0 CHECK(version>=0),ADD COLUMN edited_at timestamptz(3);
ALTER TABLE identity.post_reports ADD COLUMN interview_revision integer CHECK(interview_revision>=0);
CREATE TABLE identity.interview_report_evidence(
 post_id uuid NOT NULL REFERENCES community.posts(id) ON DELETE CASCADE,
 revision integer NOT NULL CHECK(revision>=0),source varchar(24) NOT NULL CHECK(source IN('report_capture','legacy_current')),
 title varchar(150) NOT NULL,narrative varchar(5000) NOT NULL,metadata jsonb NOT NULL,company_id uuid,
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),expires_at timestamptz(3) NOT NULL,
 PRIMARY KEY(post_id,revision),CHECK(expires_at>created_at));
CREATE INDEX interview_evidence_expiry_idx ON identity.interview_report_evidence(expires_at,post_id,revision);
CREATE TABLE identity.interview_edit_requests(
 account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,request_id uuid NOT NULL,
 post_id uuid NOT NULL REFERENCES community.posts(id) ON DELETE CASCADE,payload_hash char(64) NOT NULL,
 expected_revision integer NOT NULL CHECK(expected_revision>=0),applied_revision integer NOT NULL,changed boolean NOT NULL,
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),expires_at timestamptz(3) NOT NULL,
 PRIMARY KEY(account_id,request_id),CHECK(applied_revision IN(expected_revision,expected_revision+1) AND changed=(applied_revision=expected_revision+1)));
CREATE INDEX interview_edit_expiry_idx ON identity.interview_edit_requests(expires_at,account_id,request_id);
CREATE INDEX interview_edit_post_idx ON identity.interview_edit_requests(post_id);
CREATE FUNCTION community.interview_fields(p_post uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('roleTitle',e.role_title,'unlistedCompany',e.unlisted_company,'experienceType',e.experience_type,'stages',e.stages,'format',e.format,'topics',e.topics,'preparation',e.preparation,'experienceMonth',e.experience_month,'outcome',e.outcome) FROM community.interview_experiences e WHERE e.post_id=p_post;
$$;
CREATE FUNCTION identity.protect_interview_evidence() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='DELETE' AND current_user=(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) AND
 (NOT EXISTS(SELECT 1 FROM community.posts p WHERE p.id=OLD.post_id AND p.deleted_at IS NULL AND p.purged_at IS NULL) OR (current_setting('unlinked.interview_retention',true)='on' AND OLD.expires_at<=clock_timestamp())) THEN RETURN OLD;END IF;
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Reported interview evidence is immutable until privacy deletion or expiry';
END;$$;
CREATE TRIGGER interview_evidence_immutable BEFORE UPDATE OR DELETE ON identity.interview_report_evidence FOR EACH ROW EXECUTE FUNCTION identity.protect_interview_evidence();
CREATE FUNCTION identity.capture_interview_evidence(p_post uuid,p_source text) RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE v_post community.posts%ROWTYPE;v_revision integer;v_now timestamptz;
BEGIN
 SELECT p.* INTO v_post FROM community.posts p WHERE p.id=p_post FOR UPDATE;
 SELECT e.version INTO v_revision FROM community.interview_experiences e WHERE e.post_id=p_post FOR SHARE;
 IF v_revision IS NULL OR v_post.deleted_at IS NOT NULL OR v_post.purged_at IS NOT NULL THEN RETURN NULL;END IF;
 IF EXISTS(SELECT 1 FROM identity.interview_report_evidence e WHERE e.post_id=p_post AND e.revision=v_revision AND e.expires_at>clock_timestamp()) THEN RETURN v_revision;END IF;
 PERFORM set_config('unlinked.interview_retention','on',true);
 DELETE FROM identity.interview_report_evidence e WHERE e.post_id=p_post AND e.revision=v_revision AND e.expires_at<=clock_timestamp();
 PERFORM set_config('unlinked.interview_retention','off',true);
 v_now:=clock_timestamp();
 INSERT INTO identity.interview_report_evidence(post_id,revision,source,title,narrative,metadata,company_id,created_at,expires_at)
 VALUES(p_post,v_revision,p_source,v_post.title,v_post.body,community.interview_fields(p_post),v_post.company_id,v_now,v_now+interval '90 days');
 RETURN v_revision;
END;$$;
CREATE FUNCTION identity.capture_report_interview() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN NEW.interview_revision:=identity.capture_interview_evidence(NEW.post_id,'report_capture');RETURN NEW;END;$$;
CREATE TRIGGER capture_report_interview BEFORE INSERT ON identity.post_reports FOR EACH ROW EXECUTE FUNCTION identity.capture_report_interview();
CREATE FUNCTION community.clear_interview_revision_data() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.deleted_at IS NOT NULL OR NEW.purged_at IS NOT NULL THEN
  DELETE FROM identity.interview_report_evidence WHERE post_id=NEW.id;
  DELETE FROM identity.interview_edit_requests WHERE post_id=NEW.id;
 END IF;RETURN NEW;
END;$$;
CREATE TRIGGER clear_interview_revision_data AFTER UPDATE OF deleted_at,purged_at ON community.posts FOR EACH ROW EXECUTE FUNCTION community.clear_interview_revision_data();
CREATE FUNCTION community.validate_interview_input(p_input jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE v_month text;BEGIN
 IF p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR octet_length(p_input::text)>65536 OR NOT identity.review_keys(p_input,ARRAY['roomSlug','roleTitle','companySlug','unlistedCompany','experienceType','stages','format','topics','preparation','narrative','experienceMonth','outcome']) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact interview fields required';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_each(p_input)e WHERE (e.key IN('roomSlug','roleTitle','experienceType','format','narrative','outcome') AND jsonb_typeof(e.value)<>'string') OR (e.key IN('companySlug','unlistedCompany','preparation','experienceMonth') AND jsonb_typeof(e.value) NOT IN('string','null'))) OR jsonb_typeof(p_input->'stages')<>'array' OR jsonb_typeof(p_input->'topics')<>'array' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Typed interview fields required';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements((p_input->'stages')||(p_input->'topics'))v WHERE jsonb_typeof(v)<>'string') OR NOT community.interview_text_valid(p_input->>'roleTitle',2,100) OR NOT community.interview_text_valid(p_input->>'narrative',1,5000) OR (p_input->>'companySlug' IS NOT NULL AND p_input->>'unlistedCompany' IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid interview fields';END IF;
 v_month:=p_input->>'experienceMonth';IF v_month IS NOT NULL AND (v_month !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' OR v_month>to_char(clock_timestamp(),'YYYY-MM')) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Month precision required';END IF;
END;$$;
CREATE OR REPLACE FUNCTION community.publish_interview(p_session uuid,p_input jsonb,p_request uuid) RETURNS TABLE(id uuid,created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_id uuid;v_created boolean;v_hash text;v_previous text;v_month text;
BEGIN
 PERFORM community.validate_interview_input(p_input);v_month:=p_input->>'experienceMonth';
 v_hash:=encode(sha256(convert_to(p_input::text,'UTF8')),'hex');
 SELECT p.id,p.created INTO v_id,v_created FROM community.publish_post(p_session,p_input->>'roomSlug',(p_input->>'roleTitle')||' · Interview experience',p_input->>'narrative',p_request,p_input->>'companySlug')p;
 IF NOT v_created THEN
  SELECT s.interview_hash INTO v_previous FROM identity.post_submissions s JOIN identity.auth_sessions a ON a.user_id=s.account_id WHERE a.id=p_session AND s.request_id=p_request;
  IF v_previous IS DISTINCT FROM v_hash THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Retry interview changed';END IF;
  IF NOT EXISTS(SELECT 1 FROM community.interview_experiences e WHERE e.post_id=v_id) THEN RAISE EXCEPTION USING ERRCODE='UL410',MESSAGE='Interview removed';END IF;
  RETURN QUERY SELECT v_id,false;RETURN;
 END IF;
 INSERT INTO community.interview_experiences(post_id,role_title,unlisted_company,experience_type,stages,format,topics,preparation,experience_month,outcome)
 VALUES(v_id,p_input->>'roleTitle',p_input->>'unlistedCompany',p_input->>'experienceType',ARRAY(SELECT jsonb_array_elements_text(p_input->'stages')),p_input->>'format',ARRAY(SELECT jsonb_array_elements_text(p_input->'topics')),p_input->>'preparation',v_month,p_input->>'outcome');
 UPDATE identity.post_submissions s SET interview_hash=v_hash FROM identity.auth_sessions a WHERE a.id=p_session AND a.user_id=s.account_id AND s.request_id=p_request;
 RETURN QUERY SELECT v_id,true;
END;$$;
CREATE FUNCTION community.own_interview(p_session uuid,p_post uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_actor uuid;v_post community.posts%ROWTYPE;v_room community.rooms%ROWTYPE;v_revision integer;v_company text;
BEGIN
 SELECT a.profile_id INTO v_actor FROM identity.community_actor(p_session,false)a;
 SELECT p.* INTO v_post FROM community.posts p WHERE p.id=p_post FOR SHARE;
 IF v_post.id IS NULL OR v_post.profile_id<>v_actor THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Experience unavailable';END IF;
 IF NOT community.public_item_visible(p_post) OR v_post.is_reply THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Experience is not editable';END IF;
 SELECT e.version INTO v_revision FROM community.interview_experiences e WHERE e.post_id=p_post;
 IF v_revision IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Experience unavailable';END IF;
 SELECT r.* INTO v_room FROM community.rooms r WHERE r.id=v_post.room_id;
 SELECT c.slug INTO v_company FROM community.companies c WHERE c.id=v_post.company_id AND c.status='active' AND c.review_state='approved' AND c.review_expires_at>clock_timestamp();
 RETURN jsonb_build_object('id',p_post,'version',v_revision,'room',jsonb_build_object('id',v_room.id,'slug',v_room.slug,'name',v_room.name,'description',v_room.description),'companyUnavailable',v_post.company_id IS NOT NULL AND v_company IS NULL,'input',community.interview_fields(p_post)||jsonb_build_object('companySlug',v_company,'narrative',v_post.body));
END;$$;
CREATE FUNCTION community.edit_interview(p_session uuid,p_post uuid,p_input jsonb,p_expected integer,p_request uuid)
RETURNS TABLE(id uuid,applied_revision integer,current_revision integer,changed boolean,replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_actor uuid;v_author uuid;v_post community.posts%ROWTYPE;v_meta community.interview_experiences%ROWTYPE;v_room community.rooms%ROWTYPE;v_receipt identity.interview_edit_requests%ROWTYPE;v_hash text;v_company uuid;v_company_slug text;v_now timestamptz;v_changed boolean;v_revision integer;v_input jsonb;v_quota identity.posting_limits%ROWTYPE;
BEGIN
 IF p_request IS NULL OR p_expected IS NULL OR p_expected NOT BETWEEN 0 AND 2147483646 OR p_input IS NULL OR NOT identity.review_keys(p_input,ARRAY['roleTitle','companySlug','unlistedCompany','experienceType','stages','format','topics','preparation','narrative','experienceMonth','outcome']) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact mutable fields and expected revision required';END IF;
 SELECT a.account_id,a.profile_id INTO v_actor,v_author FROM identity.community_actor(p_session,false)a;
 SELECT p.* INTO v_post FROM community.posts p WHERE p.id=p_post FOR UPDATE;
 IF v_post.id IS NULL OR v_post.profile_id<>v_author OR v_post.is_reply THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Experience unavailable';END IF;
 IF NOT community.public_item_visible(p_post) THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Experience is not editable';END IF;
 SELECT e.* INTO v_meta FROM community.interview_experiences e WHERE e.post_id=p_post FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Experience unavailable';END IF;
 SELECT r.* INTO v_room FROM community.rooms r WHERE r.id=v_post.room_id FOR SHARE;
 v_input:=p_input||jsonb_build_object('roomSlug',v_room.slug);PERFORM community.validate_interview_input(v_input);
 v_hash:=encode(sha256(convert_to(jsonb_build_array(p_post,p_expected,p_input)::text,'UTF8')),'hex');v_now:=clock_timestamp();
 SELECT q.* INTO v_receipt FROM identity.interview_edit_requests q WHERE q.account_id=v_actor AND q.request_id=p_request;
 IF FOUND AND v_receipt.expires_at>v_now THEN
  IF v_receipt.payload_hash<>v_hash THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Retry payload changed';END IF;
  RETURN QUERY SELECT p_post,v_receipt.applied_revision,v_meta.version,v_receipt.changed,true;RETURN;
 END IF;
 IF v_meta.version<>p_expected THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Experience changed; load latest before editing';END IF;
 v_company_slug:=p_input->>'companySlug';
 IF v_company_slug IS NOT NULL THEN
  IF length(v_company_slug)>80 OR v_company_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid company';END IF;
  SELECT c.id INTO v_company FROM community.companies c WHERE c.slug=v_company_slug AND c.status='active' AND c.review_state='approved' AND c.review_expires_at>clock_timestamp() FOR SHARE;
  IF v_company IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Company unavailable for association';END IF;
 END IF;
 v_changed:=(community.interview_fields(p_post)||(jsonb_build_object('narrative',v_post.body))) IS DISTINCT FROM (p_input-'companySlug') OR v_post.company_id IS DISTINCT FROM v_company;
 SELECT q.* INTO v_quota FROM identity.posting_limits q WHERE q.account_id=v_actor;
 IF FOUND AND v_quota.window_started_at>v_now-interval '60 seconds' THEN
  IF v_quota.count>=5 THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Content change limit reached';END IF;
  UPDATE identity.posting_limits SET count=count+1 WHERE account_id=v_actor;
 ELSE INSERT INTO identity.posting_limits(account_id,window_started_at,count) VALUES(v_actor,v_now,1) ON CONFLICT(account_id) DO UPDATE SET window_started_at=EXCLUDED.window_started_at,count=1;END IF;
 v_revision:=v_meta.version;
 IF v_changed THEN
  IF EXISTS(SELECT 1 FROM identity.post_reports r WHERE r.post_id=p_post AND r.interview_revision IS NULL) AND NOT EXISTS(SELECT 1 FROM identity.interview_report_evidence e WHERE e.post_id=p_post AND e.source='legacy_current') THEN PERFORM identity.capture_interview_evidence(p_post,'legacy_current');END IF;
  UPDATE community.posts SET title=(p_input->>'roleTitle')||' · Interview experience',body=p_input->>'narrative',company_id=v_company,moderation_version=moderation_version+1 WHERE community.posts.id=p_post;
  UPDATE community.interview_experiences SET role_title=p_input->>'roleTitle',unlisted_company=p_input->>'unlistedCompany',experience_type=p_input->>'experienceType',stages=ARRAY(SELECT jsonb_array_elements_text(p_input->'stages')),format=p_input->>'format',topics=ARRAY(SELECT jsonb_array_elements_text(p_input->'topics')),preparation=p_input->>'preparation',experience_month=p_input->>'experienceMonth',outcome=p_input->>'outcome',version=version+1,edited_at=(SELECT p.updated_at FROM community.posts p WHERE p.id=p_post) WHERE post_id=p_post RETURNING version INTO v_revision;
 END IF;
 DELETE FROM identity.interview_edit_requests q WHERE q.account_id=v_actor AND q.request_id=p_request;
 INSERT INTO identity.interview_edit_requests(account_id,request_id,post_id,payload_hash,expected_revision,applied_revision,changed,created_at,expires_at) VALUES(v_actor,p_request,p_post,v_hash,p_expected,v_revision,v_changed,v_now,v_now+interval '24 hours');
 RETURN QUERY SELECT p_post,v_revision,v_revision,v_changed,false;
END;$$;
ALTER FUNCTION community.moderation_review(uuid,uuid) RENAME TO moderation_review_before_revisions;
CREATE FUNCTION community.moderation_review(p_session_id uuid,p_post_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_result jsonb;v_revision integer;v_reports jsonb;v_evidence jsonb;
BEGIN
 v_result:=community.moderation_review_before_revisions(p_session_id,p_post_id);
 SELECT e.version INTO v_revision FROM community.interview_experiences e WHERE e.post_id=p_post_id;
 IF v_revision IS NULL AND NOT EXISTS(SELECT 1 FROM identity.post_reports r WHERE r.post_id=p_post_id AND r.interview_revision IS NOT NULL) THEN RETURN v_result;END IF;
 SELECT coalesce(jsonb_agg(x.item ORDER BY x.n),'[]'::jsonb) INTO v_reports FROM(
  SELECT a.n,a.value||jsonb_build_object('interviewRevision',r.interview_revision,'evidenceAvailable',EXISTS(SELECT 1 FROM identity.interview_report_evidence e WHERE e.post_id=p_post_id AND e.revision=r.interview_revision AND e.expires_at>clock_timestamp())) AS item FROM jsonb_array_elements(v_result->'reports') WITH ORDINALITY a(value,n) JOIN identity.post_reports r ON r.id=(a.value->>'id')::uuid)x;
 SELECT coalesce(jsonb_agg(x.item ORDER BY x.revision DESC),'[]'::jsonb) INTO v_evidence FROM(
  SELECT e.revision,jsonb_build_object('revision',e.revision,'source',e.source,'title',e.title,'narrative',e.narrative,'interview',e.metadata,'companyId',e.company_id,'capturedAt',e.created_at,'expiresAt',e.expires_at) AS item FROM identity.interview_report_evidence e WHERE e.post_id=p_post_id AND e.expires_at>clock_timestamp() ORDER BY e.revision DESC LIMIT 50)x;
 RETURN jsonb_set(v_result,'{post}',(v_result->'post')||jsonb_build_object('interviewRevision',v_revision))||jsonb_build_object('reports',v_reports,'evidence',v_evidence);
END;$$;
ALTER FUNCTION identity.retention_batch(integer,boolean,timestamptz,text) RENAME TO retention_before_interview_revisions;
CREATE FUNCTION identity.retention_batch(p_limit integer,p_dry_run boolean,p_now timestamptz,p_scope text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE v_result jsonb;v_evidence integer:=0;v_receipts integer:=0;
BEGIN
 v_result:=identity.retention_before_interview_revisions(p_limit,p_dry_run,p_now,p_scope);
 IF v_result->>'status'<>'completed' THEN RETURN v_result;END IF;
 IF p_scope IN('all','community') THEN
  IF p_dry_run THEN SELECT count(*) INTO v_evidence FROM(SELECT post_id FROM identity.interview_report_evidence WHERE expires_at<=p_now LIMIT p_limit)x;
  ELSE
   PERFORM set_config('unlinked.interview_retention','on',true);
   DELETE FROM identity.interview_report_evidence e WHERE(e.post_id,e.revision) IN(SELECT post_id,revision FROM identity.interview_report_evidence WHERE expires_at<=p_now ORDER BY expires_at,post_id,revision LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS v_evidence=ROW_COUNT;
   PERFORM set_config('unlinked.interview_retention','off',true);
  END IF;
 END IF;
 IF p_scope IN('all','receipts') THEN
  IF p_dry_run THEN SELECT count(*) INTO v_receipts FROM(SELECT account_id FROM identity.interview_edit_requests WHERE expires_at<=p_now LIMIT p_limit)x;
  ELSE DELETE FROM identity.interview_edit_requests e WHERE(e.account_id,e.request_id) IN(SELECT account_id,request_id FROM identity.interview_edit_requests WHERE expires_at<=p_now ORDER BY expires_at,account_id,request_id LIMIT p_limit FOR UPDATE SKIP LOCKED);GET DIAGNOSTICS v_receipts=ROW_COUNT;END IF;
 END IF;
 RETURN jsonb_set(v_result,'{counts}',(v_result->'counts')||jsonb_build_object('expiredInterviewEvidence',v_evidence,'expiredInterviewEditReceipts',v_receipts));
END;$$;
REVOKE ALL ON identity.interview_report_evidence,identity.interview_edit_requests FROM PUBLIC;
REVOKE ALL ON FUNCTION community.interview_fields(uuid),identity.protect_interview_evidence(),identity.capture_interview_evidence(uuid,text),identity.capture_report_interview(),community.clear_interview_revision_data(),community.validate_interview_input(jsonb),community.own_interview(uuid,uuid),community.edit_interview(uuid,uuid,jsonb,integer,uuid),community.moderation_review_before_revisions(uuid,uuid),identity.retention_before_interview_revisions(integer,boolean,timestamptz,text) FROM PUBLIC;
COMMIT;

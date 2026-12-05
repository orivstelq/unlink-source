BEGIN;
CREATE TABLE identity.company_curators (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid UNIQUE REFERENCES identity.accounts(id) ON DELETE SET NULL,
 enabled boolean NOT NULL DEFAULT false, created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(), revoked_at timestamptz(3),
 window_started_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(), attempt_count integer NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 5),
 CHECK(NOT enabled OR account_id IS NOT NULL));
CREATE INDEX company_curators_expiry_idx ON identity.company_curators(revoked_at,id);
ALTER TABLE identity.company_reviews ADD COLUMN approved_by uuid, ADD COLUMN published_by uuid, ADD COLUMN redacted_at timestamptz(3);
ALTER TABLE identity.company_review_events ADD COLUMN operator_id uuid, ADD COLUMN redacted_at timestamptz(3);
ALTER TABLE identity.company_corrections ADD COLUMN redacted_at timestamptz(3);
-- Historical shared-credential decisions are never assigned invented human identities.
CREATE FUNCTION identity.unlink_company_curator() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.account_id IS NULL AND OLD.account_id IS NOT NULL THEN NEW.enabled:=false;NEW.revoked_at:=clock_timestamp();NEW.attempt_count:=0;END IF;
 RETURN NEW;
END;$$;
CREATE TRIGGER unlink_company_curator BEFORE UPDATE ON identity.company_curators FOR EACH ROW EXECUTE FUNCTION identity.unlink_company_curator();
CREATE FUNCTION identity.set_company_curator(p_profile uuid,p_enabled boolean,p_reference text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE account uuid; operator uuid;
BEGIN
 IF session_user<>(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) OR p_enabled IS NULL OR p_reference IS NULL OR p_reference !~ '^[A-Z0-9][A-Z0-9-]{2,63}$' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Authorized owner assignment required';END IF;
 SELECT a.id INTO account FROM identity.accounts a JOIN identity.account_profiles ap ON ap.account_id=a.id WHERE ap.profile_id=p_profile AND a.email_verified FOR UPDATE OF a;
 IF account IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Confirmed existing account required';END IF;
 INSERT INTO identity.company_curators(account_id,enabled,revoked_at) VALUES(account,p_enabled,CASE WHEN NOT p_enabled THEN clock_timestamp() END)
 ON CONFLICT(account_id) DO UPDATE SET enabled=EXCLUDED.enabled,revoked_at=EXCLUDED.revoked_at RETURNING id INTO operator;
 INSERT INTO identity.company_review_events(entity_kind,entity_id,action,version,operator_ref,principal,reason)
 VALUES('operator',operator,CASE WHEN p_enabled THEN 'access_granted' ELSE 'access_revoked' END,0,p_reference,session_user,'Owner-controlled curator assignment; reference is an external authorization ticket');
END;$$;
CREATE FUNCTION identity.company_curator_actor(p_session uuid,p_fresh boolean) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE operator uuid; expiry timestamptz; created timestamptz;
BEGIN
 SELECT c.id,s.expires_at,s.created_at INTO operator,expiry,created FROM identity.accounts a JOIN identity.auth_sessions s ON s.user_id=a.id JOIN identity.company_curators c ON c.account_id=a.id
 WHERE s.id=p_session AND a.email_verified AND c.enabled FOR UPDATE OF a FOR SHARE OF s,c;
 IF operator IS NULL OR expiry<=clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Authorized individual curator session required';END IF;
 IF p_fresh AND created<clock_timestamp()-interval '15 minutes' THEN RAISE EXCEPTION USING ERRCODE='UL412',MESSAGE='Fresh curator sign-in required';END IF;
 RETURN operator;
END;$$;
CREATE FUNCTION community.company_curator_attempt(p_session uuid) RETURNS TABLE(credential_id uuid,credential_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE operator uuid;
BEGIN
 operator:=identity.company_curator_actor(p_session,true);
 IF EXISTS(SELECT 1 FROM identity.company_curators WHERE id=operator AND window_started_at>clock_timestamp()-interval '1 minute' AND attempt_count>=5) THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Curator reauthentication limit';END IF;
 UPDATE identity.company_curators SET attempt_count=CASE WHEN window_started_at>clock_timestamp()-interval '1 minute' THEN attempt_count+1 ELSE 1 END,window_started_at=CASE WHEN window_started_at>clock_timestamp()-interval '1 minute' THEN window_started_at ELSE clock_timestamp() END WHERE id=operator;
 RETURN QUERY SELECT c.id,c.credential_version FROM identity.auth_credentials c JOIN identity.auth_sessions s ON s.user_id=c.user_id WHERE s.id=p_session AND c.provider_id='credential' FOR SHARE OF c;
END;$$;
CREATE FUNCTION community.company_review_read(p_session uuid,p_kind text,p_id uuid,p_limit integer,p_created timestamptz,p_cursor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM identity.company_curator_actor(p_session,false);
 RETURN community.company_review_read(p_kind,p_id,p_limit,p_created,p_cursor);
END;$$;
CREATE FUNCTION community.company_review_command(p_session uuid,p_credential uuid,p_credential_version integer,p_action text,p_input jsonb,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; review identity.company_reviews%ROWTYPE; correction identity.company_corrections%ROWTYPE; existing identity.company_review_requests%ROWTYPE; payload_hash text; result jsonb; object_id uuid; current_company jsonb; company uuid; saved_version integer; expiry timestamptz; reference text; explanation text; wanted integer; fields jsonb; n integer;
BEGIN
 PERFORM pg_advisory_xact_lock(1936617316,1668246896);
 actor:=identity.company_curator_actor(p_session,true);
 PERFORM 1 FROM identity.auth_credentials c JOIN identity.auth_sessions s ON s.user_id=c.user_id WHERE s.id=p_session AND c.id=p_credential AND c.provider_id='credential' AND c.credential_version=p_credential_version FOR SHARE OF c;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Credentials changed; reauthenticate';END IF;
 IF p_action IN('approve','publish') AND EXISTS(SELECT 1 FROM identity.company_reviews WHERE id=(p_input->>'id')::uuid AND redacted_at IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Redacted evidence requires a new source review';END IF;
 IF p_action='publish' AND NOT EXISTS(SELECT 1 FROM identity.company_reviews r JOIN identity.company_curators c ON c.id=r.approved_by JOIN identity.accounts a ON a.id=c.account_id WHERE r.id=(p_input->>'id')::uuid AND c.enabled AND a.email_verified AND r.redacted_at IS NULL) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Attributable active approval required';END IF;
 IF p_request IS NULL OR p_action IS NULL OR p_action NOT IN('save','submit','approve','reject','rereview','publish','correction','accept-correction','reject-correction','status') OR jsonb_typeof(p_input)<>'object' OR octet_length(p_input::text)>16384 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid review command';END IF;
 reference:=p_input->>'operatorRef';explanation:=btrim(p_input->>'reason');
 IF jsonb_typeof(p_input->'operatorRef') IS DISTINCT FROM 'string' OR jsonb_typeof(p_input->'reason') IS DISTINCT FROM 'string' OR reference IS NULL OR reference !~ '^[A-Z0-9][A-Z0-9-]{2,63}$' OR explanation IS NULL OR length(explanation) NOT BETWEEN 3 AND 1500 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Nonidentifying operator reference and decision reason required';END IF;
 PERFORM pg_advisory_xact_lock(1936617316,1668246896);
 payload_hash:=encode(sha256(convert_to(jsonb_build_array(actor,p_action,p_input)::text,'UTF8')),'hex');
 SELECT * INTO existing FROM identity.company_review_requests WHERE request_id=p_request;
 IF FOUND THEN IF existing.digest<>payload_hash THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Retry payload changed';END IF;RETURN existing.result;END IF;
 IF p_action='save' THEN
  IF NOT identity.review_keys(p_input,ARRAY['id','version','companyId','companyVersion','correctionId','proposed','provenance','rights','operatorRef','reason']) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid proposal fields';END IF;
  expiry:=identity.validate_company_evidence(p_input->'proposed',p_input->'provenance',p_input->'rights',false);company:=(p_input->>'companyId')::uuid;wanted:=(p_input->>'version')::integer;saved_version:=(p_input->>'companyVersion')::integer;
  IF wanted IS NULL OR saved_version IS NULL OR wanted<0 OR saved_version<0 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Saved versions required';END IF;
  IF company IS NOT NULL THEN SELECT community.company_for_review(c.slug) INTO current_company FROM community.companies c WHERE c.id=company FOR UPDATE;IF current_company IS NULL OR (current_company->>'version')::integer<>saved_version OR current_company->>'slug'<>p_input->'proposed'->>'slug' THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Company changed';END IF;END IF;
  IF p_input->>'correctionId' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM identity.company_corrections c WHERE c.id=(p_input->>'correctionId')::uuid AND c.company_id=company AND c.state='pending') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid correction link';END IF;
  object_id:=(p_input->>'id')::uuid;
  IF object_id IS NULL THEN
   IF wanted<>0 THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Invalid initial version';END IF;
   INSERT INTO identity.company_reviews(company_id,company_version,correction_id,proposed,provenance,rights) VALUES(company,saved_version,(p_input->>'correctionId')::uuid,p_input->'proposed',p_input->'provenance',p_input->'rights') RETURNING id,version INTO object_id,saved_version;
  ELSE
   SELECT * INTO review FROM identity.company_reviews WHERE id=object_id FOR UPDATE;
   IF NOT FOUND OR review.version<>wanted OR review.state NOT IN('draft','awaiting_review','needs_re_review') OR review.published_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Review changed or is final';END IF;
   UPDATE identity.company_reviews SET company_id=company,company_version=saved_version,correction_id=(p_input->>'correctionId')::uuid,proposed=p_input->'proposed',provenance=p_input->'provenance',rights=p_input->'rights',state='draft',approved_by=NULL,redacted_at=NULL,version=version+1,updated_at=clock_timestamp(),decided_at=NULL,expires_at=NULL WHERE id=object_id RETURNING version INTO saved_version;
  END IF;
  result:=jsonb_build_object('id',object_id,'version',saved_version,'state','draft');
 ELSIF p_action='correction' THEN
  IF NOT identity.review_keys(p_input,ARRAY['companyId','category','sourceUrl','operatorRef','reason']) OR p_input->>'category' NOT IN('incorrect','duplicate','rebrand','website','outdated','removal') OR NOT identity.review_url(p_input->>'sourceUrl') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid correction';END IF;
  company:=(p_input->>'companyId')::uuid;IF NOT EXISTS(SELECT 1 FROM community.companies WHERE id=company) THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Company unavailable';END IF;
  fields:=jsonb_build_array(company,p_input->>'category',explanation,p_input->>'sourceUrl');
  SELECT * INTO correction FROM identity.company_corrections WHERE digest=encode(sha256(convert_to(fields::text,'UTF8')),'hex') AND state='pending';
  IF FOUND THEN result:=jsonb_build_object('id',correction.id,'version',correction.version,'state','pending');INSERT INTO identity.company_review_requests(request_id,digest,result) VALUES(p_request,payload_hash,result);RETURN result;END IF;
  IF EXISTS(SELECT 1 FROM identity.company_review_limits WHERE principal=session_user AND window_started_at>clock_timestamp()-interval '1 minute' AND count>=30) THEN RAISE EXCEPTION USING ERRCODE='UL429',MESSAGE='Correction intake limit reached';END IF;
  INSERT INTO identity.company_review_limits(principal,window_started_at,count) VALUES(session_user,clock_timestamp(),1) ON CONFLICT(principal) DO UPDATE SET count=CASE WHEN company_review_limits.window_started_at>clock_timestamp()-interval '1 minute' THEN company_review_limits.count+1 ELSE 1 END,window_started_at=CASE WHEN company_review_limits.window_started_at>clock_timestamp()-interval '1 minute' THEN company_review_limits.window_started_at ELSE clock_timestamp() END;
  INSERT INTO identity.company_corrections(company_id,category,reason,source_url,digest) VALUES(company,p_input->>'category',explanation,p_input->>'sourceUrl',encode(sha256(convert_to(fields::text,'UTF8')),'hex')) RETURNING id INTO object_id;
  saved_version:=0;result:=jsonb_build_object('id',object_id,'version',0,'state','pending');
 ELSIF p_action IN('accept-correction','reject-correction') THEN
  IF NOT identity.review_keys(p_input,ARRAY['id','version','reviewId','operatorRef','reason']) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid correction decision';END IF;
  object_id:=(p_input->>'id')::uuid;SELECT * INTO correction FROM identity.company_corrections WHERE id=object_id FOR UPDATE;
  IF NOT FOUND OR correction.version IS DISTINCT FROM (p_input->>'version')::integer OR correction.state<>'pending' THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Correction changed';END IF;company:=correction.company_id;
  IF p_action='accept-correction' AND NOT EXISTS(SELECT 1 FROM identity.company_reviews r WHERE r.id=(p_input->>'reviewId')::uuid AND r.company_id=company AND r.published_at IS NOT NULL AND r.correction_id=object_id) AND NOT(correction.category='removal' AND EXISTS(SELECT 1 FROM community.companies WHERE id=company AND status='withdrawn')) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Apply an approved linked review or removal first';END IF;
  UPDATE identity.company_corrections SET state=CASE WHEN p_action='accept-correction' THEN 'accepted' ELSE 'rejected' END,version=version+1,closed_at=clock_timestamp() WHERE id=object_id RETURNING version INTO saved_version;
  result:=jsonb_build_object('id',object_id,'version',saved_version,'state',CASE WHEN p_action='accept-correction' THEN 'accepted' ELSE 'rejected' END);
 ELSIF p_action='status' THEN
  IF NOT identity.review_keys(p_input,ARRAY['companyId','version','status','operatorRef','reason']) OR p_input->>'status' NOT IN('inactive','withdrawn') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Only safe closure statuses are allowed';END IF;
  company:=(p_input->>'companyId')::uuid;SELECT community.company_for_review(c.slug) INTO current_company FROM community.companies c WHERE c.id=company FOR UPDATE;
  IF current_company IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Company unavailable';END IF;
  fields:=(current_company-'id'-'version')||jsonb_build_object('status',p_input->>'status','mergedIntoId',NULL);
  SELECT c.version INTO saved_version FROM community.curate_company(company,fields,(p_input->>'version')::integer) c;object_id:=company;result:=jsonb_build_object('id',company,'version',saved_version,'state',p_input->>'status');
 ELSE
  IF NOT identity.review_keys(p_input,CASE WHEN p_action IN('approve','publish') THEN ARRAY['id','version','operatorRef','reason','confirmation'] ELSE ARRAY['id','version','operatorRef','reason'] END) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid review decision';END IF;
  object_id:=(p_input->>'id')::uuid;SELECT * INTO review FROM identity.company_reviews WHERE id=object_id FOR UPDATE;
  IF NOT FOUND OR review.version IS DISTINCT FROM (p_input->>'version')::integer THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Review changed';END IF;company:=review.company_id;
  IF p_action='submit' AND review.state='draft' THEN
   UPDATE identity.company_reviews SET state='awaiting_review',version=version+1,updated_at=clock_timestamp() WHERE id=object_id;
  ELSIF p_action IN('approve','reject') AND review.state='awaiting_review' THEN
   IF p_action='approve' THEN IF p_input->>'confirmation' IS DISTINCT FROM 'APPROVE' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Explicit human approval required';END IF;expiry:=identity.validate_company_evidence(review.proposed,review.provenance,review.rights,true);END IF;
   UPDATE identity.company_reviews SET approved_by=CASE WHEN p_action='approve' THEN actor END,state=CASE WHEN p_action='approve' THEN 'approved' ELSE 'rejected' END,expires_at=expiry,decided_at=clock_timestamp(),version=version+1,updated_at=clock_timestamp() WHERE id=object_id;
  ELSIF p_action='rereview' AND review.state='approved' THEN
   UPDATE identity.company_reviews SET state='needs_re_review',version=version+1,updated_at=clock_timestamp() WHERE id=object_id;
   UPDATE community.companies c SET review_state='needs_re_review',review_expires_at=NULL,version=c.version+1 WHERE c.id=company AND c.review_state='approved' AND c.review_expires_at=review.expires_at AND NOT EXISTS(SELECT 1 FROM identity.company_reviews newer WHERE newer.company_id=company AND newer.published_at IS NOT NULL AND newer.published_version>review.published_version);
  ELSIF p_action='publish' AND review.state='approved' AND review.published_at IS NULL AND review.expires_at>clock_timestamp() AND p_input->>'confirmation'='PUBLISH' THEN
   PERFORM identity.validate_company_evidence(review.proposed,review.provenance,review.rights,true);
   IF company IS NOT NULL THEN
    SELECT community.company_for_review(c.slug) INTO current_company FROM community.companies c WHERE c.id=company FOR UPDATE;
    IF current_company IS NULL OR (current_company->>'version')::integer<>review.company_version THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Company changed since proposal';END IF;
   END IF;
   IF review.proposed->>'mergedIntoId' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM community.companies c WHERE c.id=(review.proposed->>'mergedIntoId')::uuid AND c.status='active' AND c.review_state='approved' AND c.review_expires_at>clock_timestamp()) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Review the active successor first';END IF;
   IF current_company IS NULL OR (current_company-'id'-'version'-'reviewedAt') IS DISTINCT FROM (review.proposed-'reviewedAt') OR (current_company->>'reviewedAt')::timestamptz IS DISTINCT FROM (review.proposed->>'reviewedAt')::timestamptz THEN
    SELECT c.id,c.version INTO company,saved_version FROM community.curate_company(company,review.proposed,review.company_version) c;
   ELSE saved_version:=review.company_version;END IF;
   UPDATE community.companies c SET review_state='approved',review_expires_at=review.expires_at,published_at=clock_timestamp(),version=c.version+1 WHERE c.id=company RETURNING c.version INTO saved_version;
   UPDATE identity.company_reviews SET company_id=company,published_by=actor,published_at=clock_timestamp(),published_version=saved_version,version=version+1,updated_at=clock_timestamp() WHERE id=object_id;
  ELSE RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Invalid or expired review transition';END IF;
  SELECT version INTO saved_version FROM identity.company_reviews WHERE id=object_id;
  result:=jsonb_build_object('id',object_id,'version',saved_version,'companyId',company,'state',(SELECT state FROM identity.company_reviews WHERE id=object_id));
 END IF;
 INSERT INTO identity.company_review_events(entity_kind,entity_id,company_id,action,version,operator_ref,principal,reason,operator_id) VALUES(CASE WHEN p_action='status' THEN 'company' WHEN p_action LIKE '%correction%' THEN 'correction' ELSE 'review' END,object_id,company,p_action,saved_version,reference,session_user,explanation,actor);
 INSERT INTO identity.company_review_requests(request_id,digest,result) VALUES(p_request,payload_hash,result);
 RETURN result;
END;$$;

-- The old shared-credential command cannot decide, approve or publish anymore.
CREATE OR REPLACE FUNCTION community.company_review_command(p_action text,p_input jsonb,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Use an authorized individual curator session';END;$$;
REVOKE ALL ON identity.company_curators FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.unlink_company_curator(),identity.set_company_curator(uuid,boolean,text),identity.company_curator_actor(uuid,boolean),community.company_curator_attempt(uuid),community.company_review_read(uuid,text,uuid,integer,timestamptz,uuid),community.company_review_command(uuid,uuid,integer,text,jsonb,uuid) FROM PUBLIC;
COMMIT;

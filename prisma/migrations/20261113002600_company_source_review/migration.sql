BEGIN;
ALTER TABLE community.companies ADD COLUMN review_state varchar(24) NOT NULL DEFAULT 'draft',
 ADD COLUMN review_expires_at timestamptz(3), ADD COLUMN published_at timestamptz(3);
ALTER TABLE community.companies ADD CONSTRAINT companies_review_gate CHECK(review_state IN('draft','awaiting_review','approved','rejected','needs_re_review') AND ((review_state='approved')=(review_expires_at IS NOT NULL)));
CREATE INDEX companies_review_due_idx ON community.companies(review_expires_at,id);
CREATE TABLE identity.company_corrections(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),company_id uuid NOT NULL REFERENCES community.companies(id) ON DELETE CASCADE,
 category varchar(24) NOT NULL CHECK(category IN('incorrect','duplicate','rebrand','website','outdated','removal')),
 reason varchar(1500) NOT NULL,source_url varchar(500) NOT NULL,digest char(64) NOT NULL,
 state varchar(16) NOT NULL DEFAULT 'pending' CHECK(state IN('pending','accepted','rejected')),
 version integer NOT NULL DEFAULT 0 CHECK(version>=0),created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),closed_at timestamptz(3));
CREATE UNIQUE INDEX company_corrections_active_key ON identity.company_corrections(digest) WHERE state='pending';
CREATE INDEX company_corrections_queue_idx ON identity.company_corrections(state,created_at DESC,id DESC);
CREATE TABLE identity.company_reviews(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),company_id uuid REFERENCES community.companies(id) ON DELETE SET NULL,
 company_version integer NOT NULL CHECK(company_version>=0),correction_id uuid REFERENCES identity.company_corrections(id) ON DELETE SET NULL,
 proposed jsonb NOT NULL,provenance jsonb NOT NULL,rights jsonb NOT NULL,
 state varchar(24) NOT NULL DEFAULT 'draft' CHECK(state IN('draft','awaiting_review','approved','rejected','needs_re_review')),
 version integer NOT NULL DEFAULT 0 CHECK(version>=0),created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),decided_at timestamptz(3),expires_at timestamptz(3),published_at timestamptz(3),published_version integer);
CREATE INDEX company_reviews_queue_idx ON identity.company_reviews(state,created_at DESC,id DESC);
CREATE INDEX company_reviews_company_idx ON identity.company_reviews(company_id);
CREATE INDEX company_reviews_correction_idx ON identity.company_reviews(correction_id);
CREATE TABLE identity.company_review_events(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),entity_kind varchar(16) NOT NULL,entity_id uuid NOT NULL,company_id uuid,
 action varchar(32) NOT NULL,version integer NOT NULL,operator_ref varchar(64) NOT NULL,principal text NOT NULL,
 reason varchar(1500) NOT NULL,created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp());
CREATE INDEX company_review_events_entity_idx ON identity.company_review_events(entity_kind,entity_id,created_at DESC,id DESC);
CREATE INDEX company_review_events_expiry_idx ON identity.company_review_events(created_at,id);
CREATE TABLE identity.company_review_requests(request_id uuid PRIMARY KEY,digest char(64) NOT NULL,result jsonb NOT NULL,created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp());
CREATE INDEX company_review_requests_expiry_idx ON identity.company_review_requests(created_at);
CREATE TABLE identity.company_review_limits(principal text PRIMARY KEY,window_started_at timestamptz(3) NOT NULL,count integer NOT NULL CHECK(count BETWEEN 1 AND 30));
REVOKE ALL ON identity.company_reviews,identity.company_corrections,identity.company_review_events,identity.company_review_requests,identity.company_review_limits FROM PUBLIC;
CREATE FUNCTION identity.company_audit_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='DELETE' AND current_user=(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) AND current_setting('unlinked.review_retention',true)='on' AND OLD.created_at<=clock_timestamp()-interval '365 days' THEN RETURN OLD;END IF;
 RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Company review audit is immutable';
END;$$;
CREATE TRIGGER company_audit_immutable BEFORE UPDATE OR DELETE ON identity.company_review_events FOR EACH ROW EXECUTE FUNCTION identity.company_audit_immutable();
CREATE FUNCTION identity.invalidate_company_review() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='INSERT' THEN NEW.review_state:='draft';NEW.review_expires_at:=NULL;NEW.published_at:=NULL;
 ELSIF ROW(NEW.slug,NEW.name,NEW.website,NEW.industry,NEW.description,NEW.aliases,NEW.source_type,NEW.source_url,NEW.reviewed_at,NEW.merged_into_id) IS DISTINCT FROM ROW(OLD.slug,OLD.name,OLD.website,OLD.industry,OLD.description,OLD.aliases,OLD.source_type,OLD.source_url,OLD.reviewed_at,OLD.merged_into_id) THEN NEW.review_state:='needs_re_review';NEW.review_expires_at:=NULL;
 ELSE RETURN NEW;END IF;
 INSERT INTO identity.company_review_events(entity_kind,entity_id,company_id,action,version,operator_ref,principal,reason) VALUES('company',NEW.id,NEW.id,'facts_saved',NEW.version,'DATABASE-CURATION',session_user,'Unpublished factual edit; explicit source approval required');
 RETURN NEW;
END;$$;
CREATE TRIGGER company_review_invalidated BEFORE INSERT OR UPDATE ON community.companies FOR EACH ROW EXECUTE FUNCTION identity.invalidate_company_review();
DROP POLICY public_companies ON community.companies;
CREATE POLICY public_companies ON community.companies FOR SELECT USING(status<>'withdrawn' AND review_state='approved' AND review_expires_at>clock_timestamp());
CREATE FUNCTION identity.review_keys(p_input jsonb,p_keys text[]) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT jsonb_typeof(p_input)='object' AND COALESCE((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k),'{}')=(SELECT array_agg(k ORDER BY k) FROM unnest(p_keys) k);$$;
CREATE FUNCTION identity.review_url(p_url text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT p_url IS NOT NULL AND length(p_url) BETWEEN 1 AND 500 AND p_url ~ '^https://([a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}(/[A-Za-z0-9._~!$&()*+,;=:@%/-]*)?$';$$;
CREATE FUNCTION identity.validate_company_evidence(p_proposed jsonb,p_provenance jsonb,p_rights jsonb,p_approval boolean) RETURNS timestamptz
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE field text; evidence jsonb; checked timestamptz; oldest timestamptz:=clock_timestamp(); required_fields text[]:=ARRAY['name'];
BEGIN
 IF p_proposed IS NULL OR p_provenance IS NULL OR p_rights IS NULL OR jsonb_typeof(p_proposed)<>'object' OR jsonb_typeof(p_provenance)<>'object' OR jsonb_typeof(p_rights)<>'object' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Evidence objects required';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_each(p_proposed) e WHERE (e.key IN('slug','name','sourceType','sourceUrl','reviewedAt','status') AND jsonb_typeof(e.value)<>'string') OR(e.key IN('website','industry','description','mergedIntoId') AND jsonb_typeof(e.value) NOT IN('string','null'))) OR jsonb_typeof(p_rights->'status') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Typed factual fields required';END IF;
 IF octet_length(p_proposed::text)>12000 OR octet_length(p_provenance::text)>10000 OR NOT identity.review_keys(p_proposed,ARRAY['slug','name','website','industry','description','aliases','sourceType','sourceUrl','reviewedAt','status','mergedIntoId']) OR jsonb_typeof(p_provenance)<>'object' OR NOT identity.review_keys(p_rights,ARRAY['status','basis','referenceUrl']) OR p_rights->>'status' NOT IN('pending','minimal_facts_only','permission_recorded','rejected') OR jsonb_typeof(p_rights->'basis')<>'string' OR length(btrim(p_rights->>'basis')) NOT BETWEEN 3 AND 1500 OR (p_rights->>'referenceUrl' IS NOT NULL AND NOT identity.review_url(p_rights->>'referenceUrl')) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid source assessment';END IF;
 IF NOT identity.review_url(p_proposed->>'sourceUrl') OR p_proposed->>'sourceType' NOT IN('official_site','public_registry') OR length(btrim(p_proposed->>'name')) NOT BETWEEN 1 AND 120 OR p_proposed->>'slug' !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR length(p_proposed->>'slug')>80 OR p_proposed->>'status' NOT IN('active','inactive','merged','withdrawn') OR jsonb_typeof(p_proposed->'aliases')<>'array' OR jsonb_array_length(p_proposed->'aliases')>10 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid proposed facts';END IF;
 IF p_proposed->>'website' IS NOT NULL THEN IF NOT identity.review_url(p_proposed->>'website') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid website';END IF;required_fields:=array_append(required_fields,'website');END IF;
 IF p_proposed->>'industry' IS NOT NULL THEN IF length(btrim(p_proposed->>'industry')) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid category';END IF;required_fields:=array_append(required_fields,'industry');END IF;
 IF p_proposed->>'description' IS NOT NULL THEN IF length(btrim(p_proposed->>'description')) NOT BETWEEN 1 AND 1200 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid description';END IF;required_fields:=array_append(required_fields,'description');END IF;
 IF jsonb_array_length(p_proposed->'aliases')>0 THEN required_fields:=array_append(required_fields,'aliases');END IF;
 IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_provenance) k) IS DISTINCT FROM (SELECT array_agg(k ORDER BY k) FROM unnest(required_fields) k) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unexpected provenance field';END IF;
 FOREACH field IN ARRAY required_fields LOOP
  evidence:=p_provenance->field;
  IF evidence IS NULL OR EXISTS(SELECT 1 FROM jsonb_each(evidence) e WHERE jsonb_typeof(e.value)<>'string') OR NOT identity.review_keys(evidence,ARRAY['url','checkedAt','sourceType','locator']) OR NOT identity.review_url(evidence->>'url') OR evidence->>'sourceType' NOT IN('official_site','public_registry') OR length(btrim(evidence->>'locator')) NOT BETWEEN 3 AND 300 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Field-level provenance required';END IF;
  checked:=(evidence->>'checkedAt')::timestamptz;
  IF checked IS NULL OR checked>clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid observed time';END IF;oldest:=least(oldest,checked);
 END LOOP;
 IF (p_proposed->>'reviewedAt')::timestamptz IS DISTINCT FROM oldest THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Source timestamp must match oldest field observation';END IF;
 IF p_approval AND (p_rights->>'status' NOT IN('minimal_facts_only','permission_recorded') OR oldest<=clock_timestamp()-interval '180 days' OR (p_rights->>'status'='permission_recorded' AND NOT identity.review_url(p_rights->>'referenceUrl'))) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Current sources and an affirmative usage assessment required';END IF;
 RETURN oldest+interval '180 days';
END;$$;
CREATE FUNCTION community.company_review_command(p_action text,p_input jsonb,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE review identity.company_reviews%ROWTYPE; correction identity.company_corrections%ROWTYPE; existing identity.company_review_requests%ROWTYPE; payload_hash text; result jsonb; object_id uuid; current_company jsonb; company uuid; saved_version integer; expiry timestamptz; reference text; explanation text; wanted integer; fields jsonb; n integer;
BEGIN
 IF p_request IS NULL OR p_action IS NULL OR p_action NOT IN('save','submit','approve','reject','rereview','publish','correction','accept-correction','reject-correction','status') OR jsonb_typeof(p_input)<>'object' OR octet_length(p_input::text)>16384 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid review command';END IF;
 reference:=p_input->>'operatorRef';explanation:=btrim(p_input->>'reason');
 IF jsonb_typeof(p_input->'operatorRef') IS DISTINCT FROM 'string' OR jsonb_typeof(p_input->'reason') IS DISTINCT FROM 'string' OR reference IS NULL OR reference !~ '^[A-Z0-9][A-Z0-9-]{2,63}$' OR explanation IS NULL OR length(explanation) NOT BETWEEN 3 AND 1500 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Nonidentifying operator reference and decision reason required';END IF;
 PERFORM pg_advisory_xact_lock(1936617316,1668246896);
 payload_hash:=encode(sha256(convert_to(jsonb_build_array(session_user,p_action,p_input)::text,'UTF8')),'hex');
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
   UPDATE identity.company_reviews SET company_id=company,company_version=saved_version,correction_id=(p_input->>'correctionId')::uuid,proposed=p_input->'proposed',provenance=p_input->'provenance',rights=p_input->'rights',state='draft',version=version+1,updated_at=clock_timestamp(),decided_at=NULL,expires_at=NULL WHERE id=object_id RETURNING version INTO saved_version;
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
  IF NOT identity.review_keys(p_input,CASE WHEN p_action='publish' THEN ARRAY['id','version','operatorRef','reason','confirmation'] ELSE ARRAY['id','version','operatorRef','reason'] END) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid review decision';END IF;
  object_id:=(p_input->>'id')::uuid;SELECT * INTO review FROM identity.company_reviews WHERE id=object_id FOR UPDATE;
  IF NOT FOUND OR review.version IS DISTINCT FROM (p_input->>'version')::integer THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Review changed';END IF;company:=review.company_id;
  IF p_action='submit' AND review.state='draft' THEN
   UPDATE identity.company_reviews SET state='awaiting_review',version=version+1,updated_at=clock_timestamp() WHERE id=object_id;
  ELSIF p_action IN('approve','reject') AND review.state='awaiting_review' THEN
   IF p_action='approve' THEN expiry:=identity.validate_company_evidence(review.proposed,review.provenance,review.rights,true);END IF;
   UPDATE identity.company_reviews SET state=CASE WHEN p_action='approve' THEN 'approved' ELSE 'rejected' END,expires_at=expiry,decided_at=clock_timestamp(),version=version+1,updated_at=clock_timestamp() WHERE id=object_id;
  ELSIF p_action='rereview' AND review.state='approved' THEN
   UPDATE identity.company_reviews SET state='needs_re_review',version=version+1,updated_at=clock_timestamp() WHERE id=object_id;
   UPDATE community.companies SET review_state='needs_re_review',review_expires_at=NULL WHERE id=company AND version=review.published_version;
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
   UPDATE community.companies SET review_state='approved',review_expires_at=review.expires_at,published_at=clock_timestamp() WHERE id=company;
   UPDATE identity.company_reviews SET company_id=company,published_at=clock_timestamp(),published_version=saved_version,version=version+1,updated_at=clock_timestamp() WHERE id=object_id;
  ELSE RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Invalid or expired review transition';END IF;
  SELECT version INTO saved_version FROM identity.company_reviews WHERE id=object_id;
  result:=jsonb_build_object('id',object_id,'version',saved_version,'companyId',company,'state',(SELECT state FROM identity.company_reviews WHERE id=object_id));
 END IF;
 INSERT INTO identity.company_review_events(entity_kind,entity_id,company_id,action,version,operator_ref,principal,reason) VALUES(CASE WHEN p_action='status' THEN 'company' WHEN p_action LIKE '%correction%' THEN 'correction' ELSE 'review' END,object_id,company,p_action,saved_version,reference,session_user,explanation);
 INSERT INTO identity.company_review_requests(request_id,digest,result) VALUES(p_request,payload_hash,result);
 RETURN result;
END;$$;
CREATE FUNCTION community.company_review_read(p_kind text,p_id uuid,p_limit integer,p_before timestamptz,p_before_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN('review','correction','reviews','corrections','drafts','due') OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 OR (p_before IS NULL)<>(p_before_id IS NULL) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid private review query';END IF;
 IF p_kind IN('review','correction') THEN
  IF p_kind='review' THEN SELECT to_jsonb(r)||jsonb_build_object('current',community.company_for_review(c.slug),'effectiveState',CASE WHEN r.state='approved' AND r.expires_at<=clock_timestamp() THEN 'needs_re_review' ELSE r.state END) INTO result FROM identity.company_reviews r LEFT JOIN community.companies c ON c.id=r.company_id WHERE r.id=p_id;
  ELSE SELECT to_jsonb(c) INTO result FROM identity.company_corrections c WHERE c.id=p_id;END IF;
  RETURN jsonb_build_object('record',result,'history',COALESCE((SELECT jsonb_agg(e) FROM(SELECT action,version,operator_ref,principal,reason,created_at FROM identity.company_review_events WHERE entity_id=p_id AND entity_kind=p_kind ORDER BY created_at DESC,id DESC LIMIT p_limit)e),'[]'::jsonb));
 ELSIF p_kind='due' THEN SELECT COALESCE(jsonb_agg(x),'[]') INTO result FROM(SELECT id,slug,version,review_state,review_expires_at,created_at FROM community.companies WHERE status<>'withdrawn' AND(review_state<>'approved' OR review_expires_at<=clock_timestamp()+interval '30 days') AND(p_before IS NULL OR(created_at,id)<(p_before,p_before_id)) ORDER BY created_at DESC,id DESC LIMIT p_limit)x;
 ELSIF p_kind='corrections' THEN SELECT COALESCE(jsonb_agg(x),'[]') INTO result FROM(SELECT id,company_id,category,state,version,created_at FROM identity.company_corrections WHERE state='pending' AND(p_before IS NULL OR(created_at,id)<(p_before,p_before_id)) ORDER BY created_at DESC,id DESC LIMIT p_limit)x;
 ELSE SELECT COALESCE(jsonb_agg(x),'[]') INTO result FROM(SELECT id,company_id,version,created_at,CASE WHEN state='approved' AND expires_at<=clock_timestamp() THEN 'needs_re_review' ELSE state END AS state FROM identity.company_reviews WHERE (p_kind='drafts' AND state='draft' OR p_kind='reviews' AND(state IN('awaiting_review','needs_re_review') OR state='approved' AND expires_at<=clock_timestamp())) AND(p_before IS NULL OR(created_at,id)<(p_before,p_before_id)) ORDER BY created_at DESC,id DESC LIMIT p_limit)x;END IF;
 RETURN result;
END;$$;
REVOKE ALL ON FUNCTION identity.company_audit_immutable(),identity.invalidate_company_review(),identity.review_keys(jsonb,text[]),identity.review_url(text),identity.validate_company_evidence(jsonb,jsonb,jsonb,boolean),community.company_review_command(text,jsonb,uuid),community.company_review_read(text,uuid,integer,timestamptz,uuid) FROM PUBLIC;
CREATE OR REPLACE FUNCTION community.company_page(p_query text,p_before timestamptz,p_before_id uuid,p_limit integer) RETURNS SETOF community.companies
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE terms tsquery;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 51 OR (p_before IS NULL)<>(p_before_id IS NULL) OR length(p_query)>512 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid company page'; END IF;
 IF p_query IS NOT NULL THEN terms:=to_tsquery('simple'::regconfig,p_query);IF numnode(terms)>32 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Search too broad'; END IF;END IF;
 RETURN QUERY SELECT c.* FROM community.companies c WHERE c.status<>'withdrawn' AND c.review_state='approved' AND c.review_expires_at>clock_timestamp() AND (terms IS NULL OR community.company_document(c.name,c.industry,c.description,c.aliases)@@terms) AND(p_before IS NULL OR(c.created_at,c.id)<(p_before,p_before_id)) ORDER BY c.created_at DESC,c.id DESC LIMIT p_limit;
END;
$$;
CREATE OR REPLACE FUNCTION community.publish_post(
  p_session_id uuid, p_room_slug text, p_title text, p_body text, p_request_id uuid, p_company_slug text
) RETURNS TABLE (id uuid, created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid;
  author uuid;
  room uuid;
  open_room boolean;
  session_expiry timestamptz;
  instant timestamptz;
  digest text;
  receipt identity.post_submissions%ROWTYPE;
  quota identity.posting_limits%ROWTYPE;
  published uuid; company uuid; company_status text;
  whitespace text := E' \t\n\r\f\013' || U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
  p_title := btrim(p_title, whitespace);
  p_body := btrim(p_body, whitespace);
  IF p_request_id IS NULL OR p_room_slug IS NULL OR p_room_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR length(p_room_slug) > 40 OR
     p_title IS NULL OR p_body IS NULL OR length(p_title) NOT BETWEEN 1 AND 150 OR length(p_body) NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid post';
  END IF;
  -- Serialize per account across sessions and processes. Session/room/map locks
  -- prevent revocation or ownership/policy changes racing a successful write.
  SELECT a.id, s.expires_at INTO actor, session_expiry
    FROM identity.accounts a JOIN identity.auth_sessions s ON s.user_id = a.id
    WHERE s.id = p_session_id AND a.email_verified
    FOR UPDATE OF a FOR SHARE OF s;
  instant := clock_timestamp();
  IF actor IS NULL OR session_expiry <= instant THEN
    RAISE EXCEPTION USING ERRCODE = '28000', MESSAGE = 'Active confirmed session required';
  END IF;
  SELECT ap.profile_id INTO author FROM identity.account_profiles ap WHERE ap.account_id = actor FOR SHARE;
  IF author IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'UL428', MESSAGE = 'Complete onboarding'; END IF;
  SELECT r.id, r.is_open INTO room, open_room FROM community.rooms r WHERE r.slug = p_room_slug FOR SHARE;
  IF room IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'UL404', MESSAGE = 'Room unavailable'; END IF;
  IF NOT open_room THEN RAISE EXCEPTION USING ERRCODE = 'UL403', MESSAGE = 'Room unavailable'; END IF;

  IF p_company_slug IS NOT NULL THEN
    IF length(p_company_slug)>80 OR p_company_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid company'; END IF;
    SELECT c.id,c.status INTO company,company_status FROM community.companies c WHERE c.slug=p_company_slug FOR SHARE;
    IF company IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL404',MESSAGE='Company unavailable'; END IF;
  END IF;
  digest := encode(sha256(convert_to((CASE WHEN company IS NULL THEN jsonb_build_array(room,p_title,p_body) ELSE jsonb_build_array(room,p_title,p_body,company) END)::text, 'UTF8')), 'hex');
  DELETE FROM identity.post_submissions ps WHERE ps.account_id = actor AND ps.expires_at <= instant;
  SELECT ps.* INTO receipt FROM identity.post_submissions ps WHERE ps.account_id = actor AND ps.request_id = p_request_id;
  IF FOUND THEN
    IF receipt.payload_hash <> digest THEN RAISE EXCEPTION USING ERRCODE = 'UL409', MESSAGE = 'Retry payload changed'; END IF;
    IF receipt.post_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'UL410', MESSAGE = 'Post unavailable'; END IF;
    RETURN QUERY SELECT receipt.post_id, false;
    RETURN;
  END IF;
  IF company IS NOT NULL AND (company_status<>'active' OR NOT EXISTS(SELECT 1 FROM community.companies c WHERE c.id=company AND c.review_state='approved' AND c.review_expires_at>clock_timestamp())) THEN RAISE EXCEPTION USING ERRCODE='UL403',MESSAGE='Company unavailable for new associations'; END IF;
  SELECT pl.* INTO quota FROM identity.posting_limits pl WHERE pl.account_id = actor;
  IF FOUND AND quota.window_started_at > instant - interval '60 seconds' THEN
    IF quota.count >= 5 THEN RAISE EXCEPTION USING ERRCODE = 'UL429', MESSAGE = 'Posting limit reached'; END IF;
    UPDATE identity.posting_limits SET count = count + 1 WHERE account_id = actor;
  ELSE
    INSERT INTO identity.posting_limits(account_id, window_started_at, count) VALUES (actor, instant, 1)
      ON CONFLICT (account_id) DO UPDATE SET window_started_at = EXCLUDED.window_started_at, count = 1;
  END IF;
  INSERT INTO community.posts(profile_id, room_id, title, body,company_id) VALUES (author, room, p_title, p_body,company) RETURNING community.posts.id INTO published;
  INSERT INTO identity.post_submissions(account_id, request_id, post_id, payload_hash, created_at, expires_at)
    VALUES (actor, p_request_id, published, digest, instant, instant + interval '24 hours');
  RETURN QUERY SELECT published, true;
END;
$$;
COMMIT;

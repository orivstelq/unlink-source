BEGIN;
-- Publication is a company generation even when factual values are unchanged.
CREATE OR REPLACE FUNCTION community.company_review_command(p_action text,p_input jsonb,p_request uuid) RETURNS jsonb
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
   UPDATE identity.company_reviews SET company_id=company,published_at=clock_timestamp(),published_version=saved_version,version=version+1,updated_at=clock_timestamp() WHERE id=object_id;
  ELSE RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Invalid or expired review transition';END IF;
  SELECT version INTO saved_version FROM identity.company_reviews WHERE id=object_id;
  result:=jsonb_build_object('id',object_id,'version',saved_version,'companyId',company,'state',(SELECT state FROM identity.company_reviews WHERE id=object_id));
 END IF;
 INSERT INTO identity.company_review_events(entity_kind,entity_id,company_id,action,version,operator_ref,principal,reason) VALUES(CASE WHEN p_action='status' THEN 'company' WHEN p_action LIKE '%correction%' THEN 'correction' ELSE 'review' END,object_id,company,p_action,saved_version,reference,session_user,explanation);
 INSERT INTO identity.company_review_requests(request_id,digest,result) VALUES(p_request,payload_hash,result);
 RETURN result;
END;$$;
CREATE OR REPLACE FUNCTION community.company_public_sources(p_company uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('field',e.key,'url',e.value->>'url','checkedAt',e.value->>'checkedAt') ORDER BY e.key)
 FROM community.companies c JOIN LATERAL(SELECT r.provenance FROM identity.company_reviews r WHERE r.company_id=c.id AND r.state='approved' AND r.published_at IS NOT NULL AND r.expires_at=c.review_expires_at ORDER BY r.published_version DESC,r.id DESC LIMIT 1)r ON true
 CROSS JOIN LATERAL jsonb_each(r.provenance)e
 WHERE c.id=p_company AND c.status<>'withdrawn' AND c.review_state='approved' AND c.review_expires_at>clock_timestamp()),'[]'::jsonb);
$$;
COMMIT;

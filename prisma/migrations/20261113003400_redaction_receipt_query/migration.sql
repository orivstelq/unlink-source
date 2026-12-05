BEGIN;
CREATE OR REPLACE FUNCTION community.company_review_redact(p_session uuid,p_credential uuid,p_credential_version integer,p_kind text,p_id uuid,p_version integer,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid; digest text; receipt identity.company_review_requests%ROWTYPE; company uuid; saved_version integer; result jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(1936617316,1668246896);
 actor:=identity.company_curator_actor(p_session,true);
 PERFORM 1 FROM identity.auth_credentials c JOIN identity.auth_sessions s ON s.user_id=c.user_id WHERE s.id=p_session AND c.id=p_credential AND c.provider_id='credential' AND c.credential_version=p_credential_version FOR SHARE OF c;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Credentials changed; reauthenticate';END IF;
 IF p_kind IS NULL OR p_kind NOT IN('review','correction','event') OR p_id IS NULL OR p_version IS NULL OR p_request IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact redaction target required';END IF;
 digest:=encode(sha256(convert_to(jsonb_build_array(actor,p_kind,p_id,p_version)::text,'UTF8')),'hex');
 SELECT * INTO receipt FROM identity.company_review_requests WHERE request_id=p_request;
 IF FOUND THEN IF receipt.digest<>digest THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Redaction retry changed';END IF;RETURN receipt.result;END IF;
 IF p_kind='correction' THEN
  UPDATE identity.company_corrections SET reason='[privacy redacted]',source_url='https://redacted.invalid/',digest=encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'hex'),redacted_at=clock_timestamp(),version=version+1 WHERE id=p_id AND version=p_version AND redacted_at IS NULL RETURNING company_id,version INTO company,saved_version;
 ELSIF p_kind='review' THEN
  UPDATE identity.company_reviews r SET rights=jsonb_set(jsonb_set(r.rights,'{basis}','"[privacy redacted]"'),'{referenceUrl}','null'),provenance=(SELECT jsonb_object_agg(key,jsonb_set(value,'{locator}','"[privacy redacted]"')) FROM jsonb_each(r.provenance)),redacted_at=clock_timestamp(),version=version+1,updated_at=clock_timestamp() WHERE r.id=p_id AND r.version=p_version AND r.redacted_at IS NULL RETURNING r.company_id,r.version INTO company,saved_version;
  -- Removing assessment context closes only this publication generation, never newer approvals.
  UPDATE community.companies c SET review_state='needs_re_review',review_expires_at=NULL,version=c.version+1 WHERE c.id=company AND c.version=(SELECT published_version FROM identity.company_reviews WHERE id=p_id);
 ELSE
  SELECT company_id,version INTO company,saved_version FROM identity.company_review_events WHERE id=p_id AND version=p_version AND redacted_at IS NULL FOR UPDATE;
 END IF;
 IF saved_version IS NULL THEN RAISE EXCEPTION USING ERRCODE='UL409',MESSAGE='Redaction target changed or was already redacted';END IF;
 PERFORM set_config('unlinked.company_redaction','on',true);
 UPDATE identity.company_review_events SET reason='[privacy redacted]',operator_ref='PRIVACY-REDACTED',redacted_at=clock_timestamp() WHERE redacted_at IS NULL AND CASE WHEN p_kind='event' THEN id=p_id ELSE entity_id=p_id END;
 PERFORM set_config('unlinked.company_redaction','off',true);
 -- Eliminate retained hashes of the original free text and any retry snapshots for this record.
 DELETE FROM identity.company_review_requests r WHERE r.result->>'id'=p_id::text;
 INSERT INTO identity.company_review_events(entity_kind,entity_id,company_id,action,version,operator_ref,principal,reason,operator_id) VALUES(p_kind,p_id,company,'privacy_redacted',saved_version,'PRIVACY-REDACTION',session_user,'Private notes removed; factual decisions and timestamps preserved',actor);
 result:=jsonb_build_object('id',p_id,'version',saved_version,'redacted',true);
 INSERT INTO identity.company_review_requests(request_id,digest,result) VALUES(p_request,digest,result);
 RETURN result;
END;$$;
COMMIT;

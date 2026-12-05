BEGIN;
CREATE OR REPLACE FUNCTION identity.protect_audit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE owner text:=(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database());
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.created_at<=clock_timestamp()-interval '365 days' AND current_user=owner AND session_user IN(owner,current_database()||'_retention') THEN RETURN OLD; END IF;
  ELSIF TG_OP='UPDATE' AND current_user=owner AND session_user IN(owner,current_database()||'_lifecycle') THEN
    -- Separate branches prevent referencing fields absent from the other trigger table.
    IF TG_TABLE_NAME='moderation_events' THEN
      IF (to_jsonb(NEW)-ARRAY['actor_profile_id','post_id','report_id'])=(to_jsonb(OLD)-ARRAY['actor_profile_id','post_id','report_id']) AND
        (NEW.actor_profile_id IS NULL OR NEW.actor_profile_id IS NOT DISTINCT FROM OLD.actor_profile_id) AND
        (NEW.post_id IS NULL OR NEW.post_id IS NOT DISTINCT FROM OLD.post_id) AND
        (NEW.report_id IS NULL OR NEW.report_id IS NOT DISTINCT FROM OLD.report_id) THEN RETURN NEW; END IF;
    ELSIF TG_TABLE_NAME='moderator_access_events' THEN
      IF NEW.profile_id IS NULL AND NEW.reference='PRIVACY-REDACTED' AND
        (to_jsonb(NEW)-ARRAY['profile_id','reference'])=(to_jsonb(OLD)-ARRAY['profile_id','reference']) THEN RETURN NEW; END IF;
    END IF;
  END IF;
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Audit records are immutable except restricted privacy unlinking and expiry';
END;
$$;
COMMIT;

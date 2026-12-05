BEGIN;
-- An ambiguous finalization must not discard an already committed ready image.
CREATE FUNCTION community.fail_image(p_session uuid,p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 UPDATE identity.media_uploads SET state='rejected',deleted_at=clock_timestamp() WHERE id=p_id AND account_id=actor AND state='processing';
END;$$;
REVOKE ALL ON FUNCTION community.fail_image(uuid,uuid) FROM PUBLIC;
COMMIT;

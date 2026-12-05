BEGIN;
CREATE FUNCTION community.own_image(p_session uuid,p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 SELECT a.account_id INTO actor FROM identity.community_actor(p_session,false) a;
 RETURN (SELECT jsonb_build_object('key',m.object_key,'bytes',m.byte_size) FROM identity.media_uploads m WHERE m.id=p_id AND m.account_id=actor AND m.state='ready' AND m.expires_at>clock_timestamp());
END;$$;
REVOKE ALL ON FUNCTION community.own_image(uuid,uuid) FROM PUBLIC;
COMMIT;
